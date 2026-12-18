package nodeconfig

// Port tiles: one small tile per DMX port for the device list, so a row shows
// what every port of a node is doing without opening it. Reads only
// (/api/processblock, /api/IO, /api/dmx/ports).

import (
	"fmt"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"
)

// PortTile is one DMX port as the device list draws it.
type PortTile struct {
	Port   int      `json:"port"`   // 1-based, as printed on the node
	Dir    string   `json:"dir"`    // the DMX IO's io_type: "output", "input", ...
	Short  string   `json:"short"`  // what fits on the tile: "5" (sACN 5), "A5" (Art-Net 5), "HTP", "IN", "" (nothing patched)
	Source string   `json:"source"` // the long form for the tooltip: "sACN U5 (prio 100)"
	Block  string   `json:"block"`  // the process block's name and mode, "" when the port is in none
	RDM    bool     `json:"rdm"`
	Colors []string `json:"colors"` // the block's colours as the node gives them (one or two)
	State  string   `json:"state"`  // stream_activity_state: idle, streaming, streaming_continues; "" when the node has none
	Broken bool     `json:"broken"`
}

// portTiles builds the tiles from the node's blocks, IOs and DMX port state
// (ports may be nil: firmware without /api/dmx/ports).
func portTiles(pbs, ios, ports []obj) []PortTile {
	idx := map[int]obj{}
	var dmx []obj
	for _, io := range ios {
		idx[numOr(io, "id", -1)] = io
		if str(io, "io_class", "") == "dmx" {
			if _, ok := num(io, "port_number"); ok {
				dmx = append(dmx, io)
			}
		}
	}
	sort.Slice(dmx, func(a, b int) bool { return numOr(dmx[a], "port_number", 0) < numOr(dmx[b], "port_number", 0) })
	has := func(ids []int, id int) bool {
		for _, x := range ids {
			if x == id {
				return true
			}
		}
		return false
	}
	out := make([]PortTile, 0, len(dmx))
	for _, io := range dmx {
		id, n := numOr(io, "id", -1), numOr(io, "port_number", 0)
		t := PortTile{Port: n + 1, Dir: str(io, "io_type", ""), RDM: boolean(io, "rdm"), Colors: []string{}}
		if n < len(ports) {
			t.State = str(ports[n], "stream_activity_state", "")
			t.Broken = boolean(ports[n], "broken")
		}
		for _, pb := range pbs {
			outs, ins := mapValues(pb["outputs"]), mapValues(pb["inputs"])
			feeds, takes := has(outs, id), has(ins, id)
			if !feeds && !takes {
				continue
			}
			mode := upper(str(pb, "mode", "NONE"))
			t.Block = fmt.Sprintf("%s (%s)", str(pb, "name", fmt.Sprintf("Process Block %d", numOr(pb, "id", -1))), mode)
			if cs, ok := pb["colors"].([]any); ok {
				for _, c := range cs {
					if s, ok := c.(string); ok && s != "" && len(t.Colors) < 2 {
						t.Colors = append(t.Colors, s)
					}
				}
			}
			if !feeds { // a DMX input port: the block takes its data from the line
				t.Short, t.Source = "IN", "DMX in"
				break
			}
			var srcs []obj
			for _, in := range ins {
				if s, ok := idx[in]; ok {
					srcs = append(srcs, s)
				}
			}
			texts := make([]string, len(srcs))
			for i, s := range srcs {
				texts[i] = describeIO(s).Text()
			}
			t.Source = strings.Join(texts, " + ")
			switch {
			case len(srcs) == 1:
				t.Short = shortSource(srcs[0])
			case len(srcs) > 1:
				t.Short = shortMode(mode)
			}
			break
		}
		out = append(out, t)
	}
	return out
}

// shortMode is a merge mode in the three or four letters a tile has room for.
func shortMode(mode string) string {
	switch mode {
	case "BACKUP":
		return "BKP"
	case "SWITCH":
		return "SW"
	case "XFADE":
		return "XF"
	case "CUSTOM":
		return "CUS"
	case "REROUTE":
		return "RR"
	}
	return mode
}

// shortSource is an input in as few characters as say what it is: "5" for
// sACN universe 5 (what most rigs run), "A5" for Art-Net 5.
func shortSource(io obj) string {
	u, ok := num(io, "universe")
	switch str(io, "io_class", "") {
	case "sacn":
		if ok {
			return fmt.Sprint(u)
		}
	case "artnet":
		if ok {
			return fmt.Sprintf("A%d", u)
		}
	case "dmx":
		return "DMX"
	case "internal":
		return "INT"
	}
	return "?"
}

// tileCache keeps each node's tiles for a few seconds and lets pages asking at
// the same moment share one read: a laptop and an iPad both showing the device
// list would otherwise each ask every node.
const tileMaxAge = 4 * time.Second

type tileEntry struct {
	mu     sync.Mutex
	at     time.Time
	tiles  []PortTile
	noLive bool
	err    error
}

var tileCache sync.Map // ip → *tileEntry

func readPortTiles(ip string) ([]PortTile, bool, error) {
	v, _ := tileCache.LoadOrStore(ip, &tileEntry{})
	e := v.(*tileEntry)
	e.mu.Lock()
	defer e.mu.Unlock()
	if !e.at.IsZero() && time.Since(e.at) < tileMaxAge {
		return e.tiles, e.noLive, e.err
	}
	var pbs, ios, ports []obj
	var e1, e2 error
	_, skipPorts := noLivePorts.Load(ip)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() { defer wg.Done(); pbs, ios, e1 = fetchState(ip) }()
	if !skipPorts {
		wg.Add(1)
		go func() { defer wg.Done(); ports, e2 = lumiObjects(ip, "/api/dmx/ports") }()
	}
	wg.Wait()
	if noSuchPath(e2) {
		noLivePorts.Store(ip, true)
		skipPorts, e2 = true, nil
	}
	e.at, e.noLive = time.Now(), skipPorts
	if e.err = e1; e.err == nil {
		e.err = e2
	}
	e.tiles = nil
	if e.err == nil {
		e.tiles = portTiles(pbs, ios, ports)
	}
	return e.tiles, e.noLive, e.err
}

func handlePortTiles(w http.ResponseWriter, r *http.Request) {
	ip := ipParam(w, r)
	if ip == "" {
		return
	}
	if isLocked, why := locked(ip); isLocked {
		fail(w, http.StatusConflict, fmt.Errorf("not read: %s", why))
		return
	}
	tiles, noLive, err := readPortTiles(ip)
	if err != nil {
		deviceFail(w, "port tiles "+ip, err)
		return
	}
	ok(w, obj{"ip": ip, "ports": tiles, "noLivePorts": noLive})
}
