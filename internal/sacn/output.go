package sacn

// The sACN controller behind the "sACN control" view: fixture profiles, the
// patch (which fixture sits on which universe and address) and the API that sets
// levels on the sender.
//
// A profile is a name and a list of channels, each with a type that tells the
// page how to draw its fader. A few plain ones are built in; the operator's own
// are kept in sacn-profiles.json in the user's config folder, and the patch in
// sacn-patch.json beside it, so an iPad and the laptop see the same rig.
// Levels are not saved: every run starts at zero with the output off.

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/technickirl/lighting-network-tools/internal/luminex"
)

// ChannelTypes are what a profile's channel can be. The page colours a fader by it,
// and "dimmer" is the one a fixture's tile shows first.
var ChannelTypes = []string{"dimmer", "red", "green", "blue", "white", "amber", "lime", "uv", "warm", "cool", "cyan", "magenta", "yellow", "cct", "pan", "tilt", "zoom", "strobe", "other"}

// Channel is one DMX channel of a profile.
type Channel struct {
	Name    string `json:"name"`
	Type    string `json:"type"`
	Default int    `json:"default"` // the level it sits at until moved, 0-255
	// Highlight is the level Highlight fades the channel to, 0-255, or -1 to leave
	// it where it is. A profile saved without one gets its type's usual level.
	Highlight *int `json:"highlight,omitempty"`
	// Fine marks the low half of a 16-bit pair: the channel before it is the high
	// (coarse) half, and the page draws the two as one fader. It takes that
	// channel's type, and its highlight level follows it.
	Fine bool `json:"fine,omitempty"`
}

// fineHighlight is the highlight level of a fine channel, from its coarse one's:
// full stays full (255 and 255), anything else is exact on the coarse half alone.
func fineHighlight(coarse int) int {
	switch {
	case coarse < 0:
		return -1
	case coarse == 255:
		return 255
	}
	return 0
}

// HighlightFade is how long Highlight takes to fade in and out.
var HighlightFade = 500 * time.Millisecond

// defaultHighlights fills in the channels that have no highlight level: dimmer at
// 50%, red, green and blue at full and cyan, magenta and yellow at zero, so a
// fixture shows up white without blinding anyone. A profile with no red, green or blue brings its whites up instead.
func defaultHighlights(cs []Channel) {
	rgb := false
	for _, c := range cs {
		rgb = rgb || c.Type == "red" || c.Type == "green" || c.Type == "blue"
	}
	for i := range cs {
		if cs[i].Fine && i > 0 {
			v := fineHighlight(*cs[i-1].Highlight)
			cs[i].Highlight = &v
			continue
		}
		if cs[i].Highlight != nil {
			continue
		}
		v := -1
		switch cs[i].Type {
		case "dimmer":
			v = 128
		case "red", "green", "blue":
			v = 255
		case "cyan", "magenta", "yellow":
			v = 0 // subtractive: zero is open white
		case "white", "warm", "cool":
			if !rgb {
				v = 255
			}
		}
		cs[i].Highlight = &v
	}
}

// Profile is a kind of fixture: its channels in DMX order.
type Profile struct {
	Name     string    `json:"name"`
	Channels []Channel `json:"channels"`
	BuiltIn  bool      `json:"builtIn,omitempty"`
	// RDM says which fixture this profile is, from the GDTF file it came from.
	RDM *ProfileRDM `json:"rdm,omitempty"`
	// Cells is how the fixture's separately controlled parts (a panel's zones, a
	// batten's pixels) are laid out in this mode, from its GDTF file; empty for a
	// fixture that is one light.
	Cells []ProfileCell `json:"cells,omitempty"`
}

// ProfileCell is one cell: its number in the maker's order, its column and row
// on the fixture seen from the front (from 0, top left), and its first channel.
type ProfileCell struct {
	N       int `json:"n"`
	X       int `json:"x"`
	Y       int `json:"y"`
	Channel int `json:"channel"`
}

// ProfileRDM is how a fixture read over RDM is known to be a profile: its maker and
// model IDs, and the personality numbers that are this mode. Personalities is empty
// when the file does not say, or its software versions disagree.
type ProfileRDM struct {
	ManufacturerID int    `json:"manufacturerId"`
	ModelID        int    `json:"modelId"`
	Personalities  []int  `json:"personalities"`
	Mode           string `json:"mode"` // the DMX mode's name in the file
}

func (r *ProfileRDM) valid() bool {
	if r.ManufacturerID < 1 || r.ManufacturerID > 0xFFFF || r.ModelID < 0 || r.ModelID > 0xFFFF || len(r.Personalities) > 255 || len(r.Mode) > 200 {
		return false
	}
	if r.Personalities == nil {
		r.Personalities = []int{}
	}
	for _, n := range r.Personalities {
		if n < 1 || n > 255 {
			return false
		}
	}
	return true
}

func chans(types ...string) []Channel {
	out := make([]Channel, len(types))
	for i, t := range types {
		out[i] = Channel{Name: strings.ToUpper(t[:1]) + t[1:], Type: t}
	}
	defaultHighlights(out)
	return out
}

var builtIn = []Profile{
	{Name: "Dimmer", Channels: chans("dimmer"), BuiltIn: true},
	{Name: "Dimmer + CCT", Channels: chans("dimmer", "cct"), BuiltIn: true},
	{Name: "Dimmer + RGB", Channels: chans("dimmer", "red", "green", "blue"), BuiltIn: true},
	{Name: "Dimmer + RGBW", Channels: chans("dimmer", "red", "green", "blue", "white"), BuiltIn: true},
	{Name: "RGB", Channels: chans("red", "green", "blue"), BuiltIn: true},
	{Name: "RGBA", Channels: chans("red", "green", "blue", "amber"), BuiltIn: true},
	{Name: "RGBW", Channels: chans("red", "green", "blue", "white"), BuiltIn: true},
	{Name: "RGBAW", Channels: chans("red", "green", "blue", "amber", "white"), BuiltIn: true},
	{Name: "Warm + Cool white", Channels: chans("warm", "cool"), BuiltIn: true},
}

func (p *Profile) validate() error {
	p.Name = strings.TrimSpace(p.Name)
	if p.Name == "" || len(p.Name) > 80 {
		return fmt.Errorf("a profile needs a name of up to 80 characters")
	}
	if len(p.Channels) < 1 || len(p.Channels) > 512 {
		return fmt.Errorf("a profile has 1 to 512 channels")
	}
	for i := range p.Channels {
		c := &p.Channels[i]
		c.Name = strings.TrimSpace(c.Name)
		if c.Name == "" {
			c.Name = "Ch " + strconv.Itoa(i+1)
		}
		if len(c.Name) > 40 {
			return fmt.Errorf("channel %d: the name is longer than 40 characters", i+1)
		}
		if c.Fine {
			if i == 0 {
				return fmt.Errorf("channel 1 cannot be a fine channel: a fine channel comes straight after the channel it belongs to")
			}
			if p.Channels[i-1].Fine {
				return fmt.Errorf("channel %d: the channel before it is a fine channel too; a fine channel comes straight after its coarse one", i+1)
			}
			c.Type = p.Channels[i-1].Type
		}
		ok := false
		for _, t := range ChannelTypes {
			ok = ok || t == c.Type
		}
		if !ok {
			return fmt.Errorf("channel %d: %q is not a channel type (%s)", i+1, c.Type, strings.Join(ChannelTypes, ", "))
		}
		if c.Default < 0 || c.Default > 255 {
			return fmt.Errorf("channel %d: the default level runs from 0 to 255", i+1)
		}
	}
	defaultHighlights(p.Channels)
	for i, c := range p.Channels {
		if *c.Highlight < -1 || *c.Highlight > 255 {
			return fmt.Errorf("channel %d: the highlight level runs from 0 to 255, or is left empty", i+1)
		}
	}
	p.BuiltIn = false
	if p.RDM != nil && !p.RDM.valid() {
		return fmt.Errorf("the profile's RDM details are not ones a fixture can have")
	}
	if len(p.Cells) > 256 {
		return fmt.Errorf("a profile has 256 cells at most")
	}
	spots := map[[2]int]bool{}
	for _, c := range p.Cells {
		if c.N < 1 || c.N > 256 || c.X < 0 || c.X > 31 || c.Y < 0 || c.Y > 31 || c.Channel < 0 || c.Channel > 512 || spots[[2]int{c.X, c.Y}] {
			return fmt.Errorf("the profile's cells are not a layout a fixture can have")
		}
		spots[[2]int{c.X, c.Y}] = true
	}
	return nil
}

// Fixture is one patched fixture.
type Fixture struct {
	RDMKey   string `json:"rdmKey,omitempty"`
	ID       int    `json:"id"`
	Name     string `json:"name"`
	Profile  string `json:"profile"`
	Universe int    `json:"universe"`
	Address  int    `json:"address"` // 1-512
}

// output is the controller's state: one per process.
type output struct {
	unsaved  map[string]string
	mu       sync.Mutex
	sender   *Sender
	loaded   bool
	profiles []Profile // the operator's own
	fixtures []Fixture
	nextID   int
	// Highlighted fixtures, by id: the levels their channels had before, to fade back to.
	lit map[int]map[int]byte
	// The fade a fixture is in, by id. A newer fade, Clear or Remove changes it and the old fade stops.
	fading  map[int]int
	fadeSeq int
	// restoring is, for a fixture fading back from highlight, the levels it is going back to.
	restoring map[int]map[int]byte
	// Universes the operator ticked to send with nothing on them: kept, at zero,
	// where an idle universe is otherwise let go.
	keep map[int]bool
}

var out = &output{sender: NewSender()}

// Output is the sender the controller drives.
func Output() *Sender { return out.sender }

func beside(name string) string { return filepath.Join(filepath.Dir(settingsPath()), name) }

func writeFile(path string, v any) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// load reads the saved profiles and patch once. Call with mu held.
func (o *output) load() {
	if o.loaded {
		return
	}
	o.loaded = true
	o.nextID = 1
	if b, err := os.ReadFile(beside("sacn-profiles.json")); err == nil {
		var ps []Profile
		if err := json.Unmarshal(b, &ps); err != nil {
			luminex.Warnf("sACN: %s cannot be read: %v", beside("sacn-profiles.json"), err)
		}
		for _, p := range ps {
			if p.validate() == nil && o.profile(p.Name) == nil {
				o.profiles = append(o.profiles, p)
			}
		}
	}
	if b, err := os.ReadFile(beside("sacn-patch.json")); err == nil {
		var fs []Fixture
		if err := json.Unmarshal(b, &fs); err != nil {
			luminex.Warnf("sACN: %s cannot be read: %v", beside("sacn-patch.json"), err)
		}
		for _, f := range fs {
			if f.Universe < 1 || f.Universe > MaxUniverse || f.Address < 1 || f.Address > 512 {
				continue
			}
			if o.sender.Ensure(uint16(f.Universe)) != nil {
				continue
			}
			f.ID = o.nextID
			o.nextID++
			o.fixtures = append(o.fixtures, f)
			o.defaults(f)
		}
	}
	// Which universes are sent: the ones ticked with nothing on them, and the
	// ones with a patch that were unticked.
	o.keep = map[int]bool{}
	if b, err := os.ReadFile(beside("sacn-send.json")); err == nil {
		var sv sendFile
		if err := json.Unmarshal(b, &sv); err != nil {
			luminex.Warnf("sACN: %s cannot be read: %v", beside("sacn-send.json"), err)
		}
		for _, u := range sv.Keep {
			if u >= 1 && u <= MaxUniverse && o.sender.Ensure(uint16(u)) == nil {
				o.keep[u] = true
			}
		}
		for _, u := range sv.Off {
			if u >= 1 && u <= MaxUniverse {
				_ = o.sender.SetSending(uint16(u), false) // nothing happens unless it is carried
			}
		}
	}
}

// sendFile is sacn-send.json: the universes kept with nothing on them, and the
// carried ones that are not sent.
type sendFile struct {
	Keep []int `json:"keep"`
	Off  []int `json:"off"`
}

// setSend ticks or unticks universes for sending. Universe 0 is every universe
// the sender carries. Ticking one it does not carry adds it, at zero, and keeps
// it until it is let go. Call with mu held.
func (o *output) setSend(universe int, on bool) error {
	us := []int{universe}
	if universe == 0 {
		us = us[:0]
		for _, u := range o.sender.Universes() {
			us = append(us, int(u))
		}
	} else if universe < 1 || universe > MaxUniverse {
		return fmt.Errorf("universes run from 1 to %d", MaxUniverse)
	}
	for _, u := range us {
		if _, carried := o.sender.Levels(uint16(u)); !carried {
			if !on {
				continue
			}
			o.keep[u] = true
		}
		if err := o.sender.SetSending(uint16(u), on); err != nil {
			delete(o.keep, u)
			return err
		}
	}
	if universe == 0 {
		luminex.Logf("sACN output: every universe %s", map[bool]string{true: "ticked to send", false: "unticked, none is sent"}[on])
	} else {
		luminex.Logf("sACN output: universe %d %s", universe, map[bool]string{true: "ticked to send", false: "unticked, not sent"}[on])
	}
	o.save("send")
	return nil
}

func (o *output) recordSave(what string, err error) {
	if o.unsaved == nil {
		o.unsaved = make(map[string]string)
	}
	delete(o.unsaved, what)
	if err != nil {
		o.unsaved[what] = what + ": " + err.Error()
	}
}
func (o *output) save(what string) {
	var err error
	if what == "profiles" {
		err = writeFile(beside("sacn-profiles.json"), o.profiles)
	} else if what == "send" {
		sv := sendFile{Keep: []int{}, Off: []int{}}
		for _, u := range o.sender.Universes() {
			if o.keep[int(u)] {
				sv.Keep = append(sv.Keep, int(u))
			}
			if !o.sender.Sending(u) {
				sv.Off = append(sv.Off, int(u))
			}
		}
		err = writeFile(beside("sacn-send.json"), sv)
	} else {
		err = writeFile(beside("sacn-patch.json"), o.fixtures)
		defer o.save("send") // a patch change can let a universe go
	}
	o.recordSave(what, err)
	if err != nil {
		luminex.Warnf("sACN: could not save the %s: %v", what, err)
	}
}

// profile finds a profile by name, ignoring case: the operator's own, then the built-in ones.
func (o *output) profile(name string) *Profile {
	for i := range o.profiles {
		if strings.EqualFold(o.profiles[i].Name, name) {
			return &o.profiles[i]
		}
	}
	for i := range builtIn {
		if strings.EqualFold(builtIn[i].Name, name) {
			return &builtIn[i]
		}
	}
	return nil
}

func (o *output) allProfiles() []Profile {
	all := append(append([]Profile{}, builtIn...), o.profiles...)
	sort.SliceStable(all, func(i, j int) bool {
		if all[i].BuiltIn != all[j].BuiltIn {
			return all[i].BuiltIn
		}
		return strings.ToLower(all[i].Name) < strings.ToLower(all[j].Name)
	})
	return all
}

// defaultLevels is a fixture's channels at their profile's default levels, by address.
func (o *output) defaultLevels(f Fixture) map[int]byte {
	set := map[int]byte{}
	if p := o.profile(f.Profile); p != nil {
		for i, c := range p.Channels {
			if f.Address+i <= 512 {
				set[f.Address+i] = byte(c.Default)
			}
		}
	}
	return set
}

// defaults puts a fixture's channels at their profile's default levels.
func (o *output) defaults(f Fixture) {
	if set := o.defaultLevels(f); len(set) > 0 {
		_ = o.sender.Set(uint16(f.Universe), set)
	}
}

func (o *output) footprint(f Fixture) int {
	if p := o.profile(f.Profile); p != nil {
		return len(p.Channels)
	}
	return 1
}

// highlight fades a fixture to its profile's highlight levels, or back to the
// levels it had before. Call with mu held; the fade runs on after it returns.
func (o *output) highlight(id int, on bool) error {
	var f *Fixture
	for i := range o.fixtures {
		if o.fixtures[i].ID == id {
			f = &o.fixtures[i]
		}
	}
	if f == nil {
		return fmt.Errorf("that fixture is no longer patched")
	}
	if o.lit == nil {
		o.lit, o.fading = map[int]map[int]byte{}, map[int]int{}
	}
	if o.restoring == nil {
		o.restoring = map[int]map[int]byte{}
	}
	now, _ := o.sender.Levels(uint16(f.Universe))
	from, to := map[int]byte{}, map[int]byte{}
	if on {
		if o.lit[id] != nil {
			return nil
		}
		// Turned on again while still fading back: the levels to go back to are the ones that fade was heading
		// for, not the half-faded ones on the wire now, or the fixture would be left lit when this ends.
		back := o.restoring[id]
		orig := map[int]byte{}
		if p := o.profile(f.Profile); p != nil {
			for i, c := range p.Channels {
				if a := f.Address + i; c.Highlight != nil && *c.Highlight >= 0 && a <= 512 {
					from[a], to[a] = now[a-1], byte(*c.Highlight)
					if v, ok := back[a]; ok {
						orig[a] = v
					} else {
						orig[a] = now[a-1]
					}
				}
			}
		}
		if len(to) == 0 {
			return fmt.Errorf("the profile %q has no highlight levels: set them on Profiles", f.Profile)
		}
		o.lit[id] = orig
		delete(o.restoring, id)
	} else {
		to = o.lit[id]
		if to == nil {
			return nil
		}
		for a := range to {
			from[a] = now[a-1]
		}
		delete(o.lit, id)
		o.restoring[id] = to
	}
	o.fadeSeq++
	seq := o.fadeSeq
	o.fading[id] = seq
	go o.fade(id, seq, uint16(f.Universe), from, to, HighlightFade)
	return nil
}

func (o *output) fade(id, seq int, u uint16, from, to map[int]byte, over time.Duration) {
	const steps = 20
	for s := 1; s <= steps; s++ {
		time.Sleep(over / steps)
		o.mu.Lock()
		if o.fading[id] != seq {
			o.mu.Unlock()
			return
		}
		set := map[int]byte{}
		for a, t := range to {
			set[a] = byte(int(from[a]) + (int(t)-int(from[a]))*s/steps)
		}
		_ = o.sender.Set(u, set)
		if s == steps {
			delete(o.restoring, id) // back where it was (after a fade up there is nothing to drop)
		}
		o.mu.Unlock()
	}
}

// refits checks that the fixtures patched with a profile still fit when it is saved
// as p: a profile that grows must not run a fixture past 512 or into its neighbour,
// whose channels Highlight, Remove and the defaults would then write.
func (o *output) refits(p Profile) error {
	n := len(p.Channels)
	size := func(f Fixture) int {
		if strings.EqualFold(f.Profile, p.Name) {
			return n
		}
		return o.footprint(f)
	}
	for _, f := range o.fixtures {
		if !strings.EqualFold(f.Profile, p.Name) {
			continue
		}
		if last := f.Address + n - 1; last > 512 {
			return fmt.Errorf("%q (universe %d, address %d) would run to %d, past 512, with %d channels: move or remove it first", f.Name, f.Universe, f.Address, last, n)
		}
		for _, g := range o.fixtures {
			if g.ID != f.ID && g.Universe == f.Universe && f.Address < g.Address+size(g) && g.Address < f.Address+n {
				return fmt.Errorf("with %d channels %q (universe %d, channels %d-%d) would overlap %q: move or remove one of them first", n, f.Name, f.Universe, f.Address, f.Address+n-1, g.Name)
			}
		}
	}
	if o.profile(p.Name) == nil {
		return nil // new, or gone while fixtures still name it: saving it again is how those are repaired
	}
	for _, f := range o.fixtures {
		if strings.EqualFold(f.Profile, p.Name) && o.footprint(f) != n {
			return fmt.Errorf("remove patched fixtures using %q before changing its channel count", p.Name)
		}
	}
	return nil
}

// clash names a patched fixture that shares a channel with the range, if any.
func (o *output) clash(universe, address, footprint, exceptID int) string {
	for _, f := range o.fixtures {
		if f.ID != exceptID && f.Universe == universe && address < f.Address+o.footprint(f) && f.Address < address+footprint {
			return f.Name
		}
	}
	return ""
}

var trailingNumber = regexp.MustCompile(`^(.*?)(\d+)$`)

// add patches count fixtures in a row from the address, numbering their names.
func (o *output) add(name, profile string, universe, address, count int) error {
	return o.addWithIdentity(name, profile, universe, address, count, "")
}
func (o *output) addWithIdentity(name, profile string, universe, address, count int, key string) error {
	if key != "" && (count != 1 || len(key) > 512) {
		return fmt.Errorf("invalid fixture identity")
	}
	p := o.profile(profile)
	name = strings.TrimSpace(name)
	switch {
	case p == nil:
		return fmt.Errorf("there is no profile called %q", profile)
	case universe < 1 || universe > MaxUniverse:
		return fmt.Errorf("universes run from 1 to %d", MaxUniverse)
	case address < 1 || address > 512:
		return fmt.Errorf("addresses run from 1 to 512")
	case count < 1 || count > 512:
		return fmt.Errorf("add between 1 and 512 fixtures at a time")
	case len(name) > 60:
		return fmt.Errorf("the name is longer than 60 characters")
	}
	n := len(p.Channels)
	if last := address + count*n - 1; last > 512 {
		return fmt.Errorf("%d × %s (%d channels each) from address %d would run to %d, past 512", count, p.Name, n, address, last)
	}
	if other := o.clash(universe, address, count*n, 0); other != "" {
		return fmt.Errorf("universe %d, channels %d-%d: %q is already patched there", universe, address, address+count*n-1, other)
	}
	if err := o.sender.Ensure(uint16(universe)); err != nil {
		return err
	}
	if name == "" {
		name = p.Name + " 1"
	}
	stem, first, numbered := name, 1, false
	if m := trailingNumber.FindStringSubmatch(name); m != nil {
		stem, numbered = m[1], true
		first, _ = strconv.Atoi(m[2])
	}
	for i := 0; i < count; i++ {
		f := Fixture{RDMKey: key, ID: o.nextID, Name: name, Profile: p.Name, Universe: universe, Address: address + i*n}
		if numbered {
			f.Name = stem + strconv.Itoa(first+i)
		} else if count > 1 {
			f.Name = name + " " + strconv.Itoa(i+1)
		}
		o.nextID++
		o.fixtures = append(o.fixtures, f)
		o.defaults(f)
	}
	sort.SliceStable(o.fixtures, func(i, j int) bool {
		a, b := o.fixtures[i], o.fixtures[j]
		return a.Universe < b.Universe || a.Universe == b.Universe && a.Address < b.Address
	})
	o.save("patch")
	luminex.Logf("sACN output: patched %d × %s at universe %d, address %d", count, p.Name, universe, address)
	return nil
}

// remove takes fixtures off the patch, puts their channels at zero and lets go of
// a universe that has no fixture and no level left.
func (o *output) remove(ids []int) {
	gone := map[int]bool{}
	for _, id := range ids {
		gone[id] = true
	}
	keep := o.fixtures[:0:0]
	touched := map[int]bool{}
	for _, f := range o.fixtures {
		if !gone[f.ID] {
			keep = append(keep, f)
			continue
		}
		delete(o.lit, f.ID)
		delete(o.fading, f.ID)
		delete(o.restoring, f.ID)
		set := map[int]byte{}
		for i := 0; i < o.footprint(f) && f.Address+i <= 512; i++ {
			set[f.Address+i] = 0
		}
		_ = o.sender.Set(uint16(f.Universe), set)
		touched[f.Universe] = true
		luminex.Logf("sACN output: removed %q (universe %d, address %d)", f.Name, f.Universe, f.Address)
	}
	o.fixtures = keep
	for u := range touched {
		o.releaseIfIdle(u)
	}
	o.save("patch")
}

func (o *output) releaseIfIdle(u int) {
	if o.keep[u] {
		return
	}
	for _, f := range o.fixtures {
		if f.Universe == u {
			return
		}
	}
	if l, ok := o.sender.Levels(uint16(u)); ok && l == [512]byte{} {
		o.sender.Release(uint16(u))
	}
}

// clear puts every fixture at its defaults and every other channel at zero.
func (o *output) clear() {
	o.lit, o.fading, o.restoring = map[int]map[int]byte{}, map[int]int{}, map[int]map[int]byte{} // highlights end here too
	// Each universe gets its whole new look in one Set, so no frame goes out with a fixture's defaults (a mover's
	// pan and tilt at half, say) still at zero.
	looks := map[uint16]map[int]byte{}
	for _, u := range o.sender.Universes() {
		set := map[int]byte{}
		for a := 1; a <= 512; a++ {
			set[a] = 0
		}
		looks[u] = set
	}
	for _, f := range o.fixtures {
		u := uint16(f.Universe)
		if looks[u] == nil {
			looks[u] = map[int]byte{}
		}
		for a, v := range o.defaultLevels(f) {
			looks[u][a] = v
		}
	}
	for u, set := range looks {
		if len(set) > 0 {
			_ = o.sender.Set(u, set)
		}
	}
	for _, u := range o.sender.Universes() {
		o.releaseIfIdle(int(u))
	}
	luminex.Logf("sACN output: cleared (fixtures at their defaults, everything else at zero)")
}

type fixtureView struct {
	Fixture
	Channels     []Channel `json:"channels"`
	Problem      string    `json:"problem,omitempty"`
	Highlight    bool      `json:"highlight"`    // highlighted now
	CanHighlight bool      `json:"canHighlight"` // its profile has highlight levels
}

type otherSource struct {
	Name     string `json:"name"`
	IP       string `json:"ip"`
	Priority int    `json:"priority"`
	// PerAddress: it sends a priority per channel, so its one priority does not say who wins.
	PerAddress bool `json:"perAddress,omitempty"`
}

// hearFor is how long a universe is listened to before "nobody else sends it" is believed.
// A source repeats its levels at least about once a second.
const hearFor = 1200 * time.Millisecond

// heard is the other live sources on each universe, and why the tool cannot listen when it cannot.
// It asks the receiver, which asks the sender for its universes: call it without o.mu held.
func (o *output) heard() (map[int][]otherSource, string) {
	heard := map[int][]otherSource{}
	rx, err := Shared()
	if err != nil {
		// Without the receiver nothing can be heard, so "no other source" would be a guess. Say so.
		return heard, err.Error()
	}
	own := o.sender.CID().String()
	for _, u := range rx.Status().Universes {
		for _, s := range u.Sources {
			if s.Live && !s.Preview && s.CID != own {
				heard[u.Universe] = append(heard[u.Universe], otherSource{Name: s.Name, IP: s.IP, Priority: s.Priority, PerAddress: s.PerAddressPriority})
			}
		}
	}
	return heard, ""
}

// inTheWay names a source this tool would mix with or take over by sending one of these
// universes at this priority, or is empty. A source at a higher priority is not in the way:
// nodes follow it and ignore this tool.
func inTheWay(heard map[int][]otherSource, us []uint16, priority int) string {
	for _, u := range us {
		for _, s := range heard[int(u)] {
			if s.Priority > priority && !s.PerAddress {
				continue
			}
			name := s.Name
			if name == "" {
				name = "another source"
			}
			return fmt.Sprintf("%s (%s, priority %d) is sending universe %d, and nodes would mix this tool's levels with it or follow this tool instead. Nothing was sent. Tick \"Send over other sources\" to send anyway.", name, s.IP, s.Priority, u)
		}
	}
	return ""
}

// mayJoin refuses to begin sending these universes while another source is in the way,
// unless over is set. It listens first where the receiver has not yet. When the tool
// cannot listen at all it lets the send go: the page says so in its banner.
// Call it without o.mu held.
func (o *output) mayJoin(us []uint16, priority int, over bool) error {
	if over || len(us) == 0 {
		return nil
	}
	rx, err := Shared()
	if err != nil {
		return nil
	}
	rx.Hear(us, hearFor)
	heard, _ := o.heard()
	if msg := inTheWay(heard, us, priority); msg != "" {
		luminex.Warnf("sACN output: refused, %s", msg)
		return errors.New(msg)
	}
	return nil
}

// ticked is the carried universes that are sent while the output is on.
func (o *output) ticked() []uint16 {
	o.mu.Lock()
	o.load()
	o.mu.Unlock()
	us := []uint16{}
	for _, u := range o.sender.Universes() {
		if o.sender.Sending(u) {
			us = append(us, u)
		}
	}
	return us
}

// wouldBegin is those of these universes the running output is not sending yet,
// or none when the output is off (Start checks them all then).
func (o *output) wouldBegin(us ...int) []uint16 {
	if !o.sender.State().Running {
		return nil
	}
	o.mu.Lock()
	o.load()
	o.mu.Unlock()
	var out []uint16
	for _, u := range us {
		if u >= 1 && u <= MaxUniverse && !o.sender.Sending(uint16(u)) {
			out = append(out, uint16(u))
		}
	}
	return out
}

type outUniverse struct {
	Universe int           `json:"universe"`
	Levels   string        `json:"levels"` // base64 of 512 octets
	Fixtures int           `json:"fixtures"`
	Sending  bool          `json:"sending"` // ticked: sent while the output is on
	Others   []otherSource `json:"others"`  // other sources heard on this universe right now
}

type outState struct {
	Unsaved []string `json:"unsaved,omitempty"`
	SenderState
	Dry        bool              `json:"dry"`
	Interfaces []OutputInterface `json:"interfaces"`
	Universes  []outUniverse     `json:"universes"`
	Fixtures   []fixtureView     `json:"fixtures"`
	Profiles   []Profile         `json:"profiles"`
	Types      []string          `json:"types"`
	MaxOutput  int               `json:"maxOutput"`
	Folder     string            `json:"folder"`
	// RxError is why the tool cannot listen for other sources, when it cannot: then "others" being empty
	// does not mean nobody else is sending.
	RxError string `json:"rxError,omitempty"`
}

func (o *output) state() outState {
	// Ask the receiver first: it asks the sender for its universes, so neither lock is held across the other.
	heard, rxError := o.heard()
	o.mu.Lock()
	defer o.mu.Unlock()
	o.load()
	st := outState{
		SenderState: o.sender.State(), Dry: luminex.DryRun, Interfaces: OutputInterfaces(),
		Universes: []outUniverse{}, Fixtures: []fixtureView{}, Profiles: o.allProfiles(), Types: ChannelTypes,
		MaxOutput: MaxOutput, Folder: filepath.Dir(settingsPath()), RxError: rxError,
	}
	for _, msg := range o.unsaved {
		st.Unsaved = append(st.Unsaved, msg)
	}
	if !st.Running {
		s := loadSettings()
		if st.Interface == "" {
			st.Interface = s.Interface
		}
		st.SendTo = DefaultSendTo
		if s.SendTo == SendMulticast || s.SendTo == SendUnicast {
			st.SendTo = s.SendTo
		}
		if s.Priority != nil {
			st.Priority = *s.Priority
		}
		if s.Name != "" {
			st.Name = s.Name
		}
	}
	count := map[int]int{}
	for _, f := range o.fixtures {
		v := fixtureView{Fixture: f, Channels: []Channel{}, Highlight: o.lit[f.ID] != nil}
		if p := o.profile(f.Profile); p == nil {
			v.Problem = fmt.Sprintf("The profile %q is gone. Remove this fixture, or save a profile with that name.", f.Profile)
		} else {
			v.Channels = p.Channels
			for _, c := range p.Channels {
				v.CanHighlight = v.CanHighlight || c.Highlight != nil && *c.Highlight >= 0
			}
			if f.Address+len(p.Channels)-1 > 512 {
				v.Problem = "Runs past channel 512 with this profile."
			} else if other := o.clash(f.Universe, f.Address, len(p.Channels), f.ID); other != "" {
				v.Problem = fmt.Sprintf("Shares channels with %q since its profile changed.", other)
			}
		}
		count[f.Universe]++
		st.Fixtures = append(st.Fixtures, v)
	}
	for _, u := range o.sender.Universes() {
		l, _ := o.sender.Levels(u)
		others := heard[int(u)]
		if others == nil {
			others = []otherSource{}
		}
		st.Universes = append(st.Universes, outUniverse{Universe: int(u), Levels: base64.StdEncoding.EncodeToString(l[:]), Fixtures: count[int(u)], Sending: o.sender.Sending(u), Others: others})
	}
	return st
}

func readBody(r *http.Request, v any) error {
	b, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		return err
	}
	if len(b) == 0 {
		return nil
	}
	return json.Unmarshal(b, v)
}

const gdtfMaxFile = 64 << 20 // a .gdtf with 3D models in it can be tens of MB

// mountOutput registers the controller's API.
func mountOutput(mux *http.ServeMux) {
	o := out
	// The shell only needs metadata. Do not start discovery or load the patch here.
	mux.HandleFunc("GET /api/sacn/out/status", func(w http.ResponseWriter, r *http.Request) {
		o.mu.Lock()
		st := o.sender.State()
		us := []uint16{}
		for _, u := range o.sender.Universes() {
			if o.sender.Sending(u) {
				us = append(us, u)
			}
		}
		warnings := []string{}
		for _, msg := range o.unsaved {
			warnings = append(warnings, msg)
		}
		o.mu.Unlock()
		writeJSON(w, 200, map[string]any{"running": st.Running, "dry": luminex.DryRun, "priority": st.Priority, "interface": st.Interface, "sendTo": st.SendTo, "universes": us, "error": st.Error, "unsaved": warnings})
	})
	fail := func(w http.ResponseWriter, err error) { writeJSON(w, 400, map[string]string{"error": err.Error()}) }
	// do runs a change with the state locked and answers with the new state.
	do := func(w http.ResponseWriter, change func() error) {
		o.mu.Lock()
		o.load()
		err := change()
		o.mu.Unlock()
		if err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, o.state())
	}
	mux.HandleFunc("GET /api/sacn/out", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, o.state()) })
	mux.HandleFunc("POST /api/sacn/out/start", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Interface string `json:"interface"`
			Priority  *int   `json:"priority"`
			Name      string `json:"name"`
			// SendTo is multicast (the default) or unicast; unicast goes to each of Destinations,
			// the page's LumiNodes and LumiCores, which the sender checks again.
			SendTo       string   `json:"sendTo"`
			Destinations []string `json:"destinations"`
			// OverOthers starts even where another source is sending one of the universes.
			OverOthers bool `json:"overOthers"`
		}
		if err := readBody(r, &body); err != nil {
			fail(w, err)
			return
		}
		if body.Priority == nil {
			p := DefaultPriority
			body.Priority = &p
		}
		if !o.sender.State().Running {
			if err := o.mayJoin(o.ticked(), *body.Priority, body.OverOthers); err != nil {
				fail(w, err)
				return
			}
		}
		do(w, func() error {
			if len(o.sender.Universes()) == 0 {
				return fmt.Errorf("nothing to send yet: patch a fixture or set a channel first")
			}
			name := strings.TrimSpace(body.Name)
			switch body.SendTo {
			case "", SendMulticast:
				body.SendTo = SendMulticast
				if err := o.sender.Start(body.Interface, *body.Priority, name); err != nil {
					return err
				}
			case SendUnicast:
				if err := o.sender.StartUnicast(body.Destinations, *body.Priority, name); err != nil {
					return err
				}
			default:
				return fmt.Errorf("send to %q: it is multicast or unicast", body.SendTo)
			}
			err := updateSettings(func(s *settings) {
				if body.SendTo == SendMulticast {
					s.Interface = body.Interface // unicast has none; the last one stays for multicast
				}
				s.Priority, s.Name, s.SendTo = body.Priority, name, body.SendTo
			})
			o.recordSave("output settings", err)
			if err != nil {
				luminex.Warnf("sACN: could not save the output settings: %v", err)
			}
			return nil
		})
	})
	mux.HandleFunc("POST /api/sacn/out/stop", func(w http.ResponseWriter, r *http.Request) {
		o.sender.Stop()
		writeJSON(w, 200, o.state())
	})
	mux.HandleFunc("POST /api/sacn/out/levels", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Universe   int      `json:"universe"`
			Set        [][2]int `json:"set"` // [address, level] pairs
			OverOthers bool     `json:"overOthers"`
		}
		if err := readBody(r, &body); err != nil {
			fail(w, err)
			return
		}
		set := map[int]byte{}
		for _, p := range body.Set {
			if p[1] < 0 || p[1] > 255 {
				fail(w, fmt.Errorf("levels run from 0 to 255"))
				return
			}
			set[p[0]] = byte(p[1])
		}
		if body.Universe < 1 || body.Universe > MaxUniverse {
			fail(w, fmt.Errorf("universes run from 1 to %d", MaxUniverse))
			return
		}
		// A level on a universe the running output does not carry yet starts sending it.
		if _, carried := o.sender.Levels(uint16(body.Universe)); !carried {
			if err := o.mayJoin(o.wouldBegin(body.Universe), o.sender.State().Priority, body.OverOthers); err != nil {
				fail(w, err)
				return
			}
		}
		if err := o.sender.Set(uint16(body.Universe), set); err != nil {
			fail(w, err)
			return
		}
		writeJSON(w, 200, map[string]bool{"ok": true})
	})
	mux.HandleFunc("POST /api/sacn/out/clear", func(w http.ResponseWriter, r *http.Request) {
		do(w, func() error { o.clear(); return nil })
	})
	mux.HandleFunc("POST /api/sacn/out/release", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Universe int `json:"universe"`
		}
		if err := readBody(r, &body); err != nil {
			fail(w, err)
			return
		}
		do(w, func() error {
			for _, f := range o.fixtures {
				if f.Universe == body.Universe {
					return fmt.Errorf("universe %d has fixtures patched: remove them first", body.Universe)
				}
			}
			o.sender.Release(uint16(body.Universe))
			delete(o.keep, body.Universe)
			o.save("send")
			luminex.Logf("sACN output: let go of universe %d", body.Universe)
			return nil
		})
	})
	// Tick or untick a universe for sending; universe 0 is every one carried.
	mux.HandleFunc("POST /api/sacn/out/send", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Universe   int  `json:"universe"`
			On         bool `json:"on"`
			OverOthers bool `json:"overOthers"`
		}
		if err := readBody(r, &body); err != nil {
			fail(w, err)
			return
		}
		if body.On {
			us := []int{body.Universe}
			if body.Universe == 0 {
				us = us[:0]
				for _, u := range o.sender.Universes() {
					us = append(us, int(u))
				}
			}
			if err := o.mayJoin(o.wouldBegin(us...), o.sender.State().Priority, body.OverOthers); err != nil {
				fail(w, err)
				return
			}
		}
		do(w, func() error { return o.setSend(body.Universe, body.On) })
	})
	mux.HandleFunc("POST /api/sacn/out/fixtures/add", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Name     string `json:"name"`
			Profile  string `json:"profile"`
			Universe int    `json:"universe"`
			Address  int    `json:"address"`
			Count    int    `json:"count"`
			RDMKey   string `json:"rdmKey"`
			// OverOthers patches onto a universe the running output would then start sending over another source.
			OverOthers bool `json:"overOthers"`
		}
		if err := readBody(r, &body); err != nil {
			fail(w, err)
			return
		}
		if _, carried := o.sender.Levels(uint16(max(body.Universe, 0))); !carried {
			if err := o.mayJoin(o.wouldBegin(body.Universe), o.sender.State().Priority, body.OverOthers); err != nil {
				fail(w, err)
				return
			}
		}
		if body.Count == 0 {
			body.Count = 1
		}
		do(w, func() error {
			return o.addWithIdentity(body.Name, body.Profile, body.Universe, body.Address, body.Count, body.RDMKey)
		})
	})
	mux.HandleFunc("POST /api/sacn/out/fixtures/remove", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			IDs []int `json:"ids"`
		}
		if err := readBody(r, &body); err != nil {
			fail(w, err)
			return
		}
		do(w, func() error { o.remove(body.IDs); return nil })
	})
	mux.HandleFunc("POST /api/sacn/out/fixtures/highlight", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			ID int  `json:"id"`
			On bool `json:"on"`
		}
		if err := readBody(r, &body); err != nil {
			fail(w, err)
			return
		}
		do(w, func() error { return o.highlight(body.ID, body.On) })
	})
	mux.HandleFunc("POST /api/sacn/out/profiles/save", func(w http.ResponseWriter, r *http.Request) {
		var p Profile
		if err := readBody(r, &p); err != nil {
			fail(w, fmt.Errorf("that is not a profile: %v", err))
			return
		}
		do(w, func() error {
			if err := p.validate(); err != nil {
				return err
			}
			for _, b := range builtIn {
				if strings.EqualFold(b.Name, p.Name) {
					return fmt.Errorf("%q is a built-in profile: save yours under another name", b.Name)
				}
			}
			if err := o.refits(p); err != nil {
				return err
			}
			replaced := false
			for i := range o.profiles {
				if strings.EqualFold(o.profiles[i].Name, p.Name) {
					// An edit on the page sends name and channels only: the profile is still that fixture's mode
					// while it has as many channels.
					if p.RDM == nil && len(p.Channels) == len(o.profiles[i].Channels) {
						p.RDM = o.profiles[i].RDM
						if p.Cells == nil {
							p.Cells = o.profiles[i].Cells
						}
					}
					o.profiles[i], replaced = p, true
				}
			}
			if !replaced {
				o.profiles = append(o.profiles, p)
			}
			o.save("profiles")
			luminex.Logf("sACN output: saved profile %q (%d channels)", p.Name, len(p.Channels))
			return nil
		})
	})
	// A GDTF file, sent as it is: one profile per DMX mode. A profile of the same name is replaced,
	// unless patched fixtures would no longer fit.
	mux.HandleFunc("POST /api/sacn/out/profiles/gdtf", func(w http.ResponseWriter, r *http.Request) {
		file, err := io.ReadAll(io.LimitReader(r.Body, gdtfMaxFile+1))
		if err != nil || len(file) > gdtfMaxFile {
			fail(w, fmt.Errorf("the file could not be read, or is larger than %d MB", gdtfMaxFile>>20))
			return
		}
		g, err := ReadGDTF(file)
		if err != nil {
			fail(w, err)
			return
		}
		saved := []string{}
		o.mu.Lock()
		o.load()
		for _, p := range g.Profiles {
			why := ""
			for _, b := range builtIn {
				if strings.EqualFold(b.Name, p.Name) {
					why = "a built-in profile has that name"
				}
			}
			if err := o.refits(p); why == "" && err != nil {
				why = err.Error()
			}
			if why != "" {
				g.Skipped = append(g.Skipped, p.Name+": "+why)
				continue
			}
			replaced := false
			for i := range o.profiles {
				if strings.EqualFold(o.profiles[i].Name, p.Name) {
					o.profiles[i], replaced = p, true
				}
			}
			if !replaced {
				o.profiles = append(o.profiles, p)
			}
			saved = append(saved, p.Name)
		}
		if len(saved) > 0 {
			o.save("profiles")
		}
		o.mu.Unlock()
		luminex.Logf("sACN output: GDTF %q gave %d profile(s), %d left out", g.Fixture, len(saved), len(g.Skipped))
		writeJSON(w, 200, map[string]any{"out": o.state(), "fixture": g.Fixture, "saved": saved, "skipped": g.Skipped, "rdm": g.RDM})
	})
	mux.HandleFunc("POST /api/sacn/out/profiles/delete", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Name string `json:"name"`
		}
		if err := readBody(r, &body); err != nil {
			fail(w, err)
			return
		}
		do(w, func() error {
			for i := range o.profiles {
				if strings.EqualFold(o.profiles[i].Name, body.Name) {
					for _, f := range o.fixtures {
						if strings.EqualFold(f.Profile, body.Name) {
							return fmt.Errorf("%q uses this profile: remove the fixtures first", f.Name)
						}
					}
					o.profiles = append(o.profiles[:i], o.profiles[i+1:]...)
					o.save("profiles")
					return nil
				}
			}
			return fmt.Errorf("there is no saved profile called %q", body.Name)
		})
	})
}
