package commission

// The port strip of a GigaCore on the device list: per port, link, disabled, the
// group it is in (with the switch's colour for it) and PoE. Reads only.
//
//	Gen2  GET /api/ports/port    →  [{port_number, legend, enabled, link_state ("down", "1gbps fdx", …),
//	                                  member_of {type: "group"|"trunk", id}}]
//	      GET /api/groups/group  →  [{group_id, name, color}]
//	      GET /api/poe/ports     →  [{port_number, enabled, indication ("disabled"|"enabled"|"sourcing"|"error")}]
//	      From the WebApi 1.5.0 spec; member_of was seen on a real 20t (docs/device-facts.md). The list reads
//	      themselves have not been checked on a real switch by this tool.
//	Gen1  GET /config/groups     →  see groups.go: each port's group and colour (read on a real GigaCore 10).
//	      GET /config/ports      →  one "|"-separated record per port, fields split by "/". Only the first field
//	                                (the port number) is known. A field that reads exactly "Up" or "Down" is taken
//	                                as the link; with neither, the link shows as not known. Enabled and PoE are
//	                                not read on Gen1.

import (
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/technickirl/lighting-network-tools/internal/luminex"
)

// SwitchPort is one port of the strip.
type SwitchPort struct {
	Port     int    `json:"port"`
	Legend   string `json:"legend,omitempty"`
	Link     string `json:"link"`            // "up", "down" or "" (not known)
	Speed    string `json:"speed,omitempty"` // the switch's own words: "1gbps fdx"
	Disabled bool   `json:"disabled"`
	Group    string `json:"group"`           // the group's (or trunk's) name
	Color    string `json:"color"`           // the switch's colour for the group, "" for a trunk
	Trunk    bool   `json:"trunk,omitempty"` // in a trunk, not a group
	PoE      string `json:"poe,omitempty"`   // "sourcing", "error" or ""
}

func gen2Ports(portsJSON, groupsJSON, poeJSON string) ([]SwitchPort, error) {
	var ports []struct {
		Number    int    `json:"port_number"`
		Legend    string `json:"legend"`
		Enabled   *bool  `json:"enabled"`
		LinkState string `json:"link_state"`
		MemberOf  struct {
			Type string `json:"type"`
			ID   int    `json:"id"`
		} `json:"member_of"`
	}
	if err := json.Unmarshal([]byte(portsJSON), &ports); err != nil {
		return nil, fmt.Errorf("unexpected port list: %v", err)
	}
	var groups []struct {
		ID    int    `json:"group_id"`
		Name  string `json:"name"`
		Color string `json:"color"`
	}
	_ = json.Unmarshal([]byte(groupsJSON), &groups) // without it the strip has no colours
	var poe []struct {
		Number     int    `json:"port_number"`
		Indication string `json:"indication"`
	}
	_ = json.Unmarshal([]byte(poeJSON), &poe)
	out := make([]SwitchPort, 0, len(ports))
	for _, p := range ports {
		sp := SwitchPort{Port: p.Number, Legend: p.Legend, Disabled: p.Enabled != nil && !*p.Enabled}
		switch ls := strings.ToLower(strings.TrimSpace(p.LinkState)); ls {
		case "", "unknown":
		case "down":
			sp.Link = "down"
		default:
			sp.Link, sp.Speed = "up", ls
		}
		if p.MemberOf.Type == "trunk" {
			sp.Trunk, sp.Group = true, fmt.Sprintf("Trunk %d", p.MemberOf.ID)
		} else {
			for _, g := range groups {
				if g.ID == p.MemberOf.ID {
					sp.Group, sp.Color = g.Name, g.Color
				}
			}
		}
		for _, e := range poe {
			if e.Number == p.Number && (e.Indication == "sourcing" || e.Indication == "error") {
				sp.PoE = e.Indication
			}
		}
		out = append(out, sp)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Port < out[j].Port })
	return out, nil
}

func gen1Ports(portsTxt string, groups []GroupInfo) []SwitchPort {
	var out []SwitchPort
	for _, rec := range strings.Split(portsTxt, "|") {
		f := strings.Split(strings.TrimSpace(rec), "/")
		n, err := strconv.Atoi(f[0])
		if err != nil {
			continue
		}
		sp := SwitchPort{Port: n}
		for _, x := range f[1:] {
			switch strings.ToLower(x) {
			case "up":
				sp.Link = "up"
			case "down":
				sp.Link = "down"
			}
		}
		// The group the port is an untagged member of; ISL only when it is in no other.
		for _, g := range groups {
			in := false
			for _, p := range g.Ports {
				in = in || p == n
			}
			if in && (sp.Group == "" || g.Type != "ISL") {
				sp.Group, sp.Color, sp.Trunk = g.Name, g.Color, g.Type == "ISL"
			}
		}
		out = append(out, sp)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Port < out[j].Port })
	return out
}

func readSwitchPorts(d luminex.Device) ([]SwitchPort, error) {
	auth, needsPw, err := findAuth(d, nil)
	if err != nil {
		return nil, fmt.Errorf("%s", noAnswerText(d, err))
	}
	if needsPw {
		return nil, fmt.Errorf("it has a password set")
	}
	switch d.APIKind {
	case "gen2":
		ports, err := getText(d, "/api/ports/port", auth)
		if err != nil {
			return nil, err
		}
		groups, _ := getText(d, "/api/groups/group", auth)
		poe := ""
		if _, none := noPoE.Load(d.ID); !none {
			if poe, err = getText(d, "/api/poe/ports", auth); err != nil {
				noPoE.Store(d.ID, true) // a switch without PoE: not asked again
			}
		}
		return gen2Ports(ports, groups, poe)
	case "gen1":
		ports, err := getText(d, "/config/ports", auth)
		if err != nil {
			return nil, err
		}
		var groups []GroupInfo
		if txt, err := getText(d, "/config/groups", auth); err == nil {
			groups, _ = parseGen1Groups(txt)
		}
		return gen1Ports(ports, groups), nil
	}
	return nil, fmt.Errorf("not a GigaCore this tool can read")
}

var noPoE sync.Map // device id → true: /api/poe/ports did not answer

// A switch's strip is kept for a few seconds, so two pages showing the device
// list share one read.
const switchPortsMaxAge = 8 * time.Second

type switchPortsEntry struct {
	mu    sync.Mutex
	at    time.Time
	ports []SwitchPort
	err   error
}

var switchPortsCache sync.Map // device id → *switchPortsEntry

func handleSwitchPorts(w http.ResponseWriter, r *http.Request) {
	devs, msg := lookup([]string{r.PathValue("id")})
	if msg != "" {
		writeJSON(w, 400, map[string]string{"error": msg})
		return
	}
	d := devs[0]
	if d.Family != "gigacore" {
		writeJSON(w, 400, map[string]string{"error": "Not a GigaCore."})
		return
	}
	if busy, why := Locked(d.IP); busy {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Not read: " + why})
		return
	}
	v, _ := switchPortsCache.LoadOrStore(d.ID, &switchPortsEntry{})
	e := v.(*switchPortsEntry)
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.at.IsZero() || time.Since(e.at) >= switchPortsMaxAge {
		e.ports, e.err = readSwitchPorts(d)
		e.at = time.Now()
	}
	if e.err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": e.err.Error()})
		return
	}
	writeJSON(w, 200, map[string]any{"id": d.ID, "ports": e.ports})
}
