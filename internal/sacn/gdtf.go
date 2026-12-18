package sacn

// Reading a GDTF fixture file (DIN SPEC 15800) into profiles: one per DMX mode.
//
// A .gdtf is a zip holding description.xml. What is read from it:
//
//	FixtureType Name / LongName / Manufacturer
//	DMXModes/DMXMode Name, Geometry
//	  DMXChannels/DMXChannel DMXBreak, Offset ("1,2": coarse then fine), Highlight ("255/1" or "None"),
//	                         Geometry, InitialFunction, Default (GDTF 1.0)
//	    LogicalChannel Attribute
//	      ChannelFunction Name, Default ("128/1")
//	Geometries: a channel on a geometry that the mode reaches through GeometryReference elements
//	            is one channel per reference, moved by the reference's Break DMXOffset (the cells
//	            of a batten).
//
//	Protocols/FTRDM ManufacturerID, DeviceModelID (hex)
//	  SoftwareVersionID Value
//	    DMXPersonality Value (hex), DMXMode: which RDM personality is which mode
//
// A profile here is one run of channels on one universe, so a mode that uses more
// than one DMX break is left out and said so. Wheels, channel sets, relations, macros
// and 3D models are not read. Written from the published spec and tried on files made
// for the tests; a maker's own file may hold something this does not expect.

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"sort"
	"strconv"
	"strings"
)

const gdtfMaxXML = 16 << 20 // description.xml, unpacked

type gdtfNode struct {
	XMLName  xml.Name
	Attrs    []xml.Attr `xml:",any,attr"`
	Children []gdtfNode `xml:",any"`
}

func (n *gdtfNode) attr(name string) string {
	for _, a := range n.Attrs {
		if a.Name.Local == name {
			return strings.TrimSpace(a.Value)
		}
	}
	return ""
}

func (n *gdtfNode) child(name string) *gdtfNode {
	for i := range n.Children {
		if n.Children[i].XMLName.Local == name {
			return &n.Children[i]
		}
	}
	return nil
}

func (n *gdtfNode) all(name string) []*gdtfNode {
	var out []*gdtfNode
	for i := range n.Children {
		if n.Children[i].XMLName.Local == name {
			out = append(out, &n.Children[i])
		}
	}
	return out
}

// GDTFImport is what one file gave.
type GDTFImport struct {
	Fixture  string    `json:"fixture"`
	Profiles []Profile `json:"profiles"`
	Skipped  []string  `json:"skipped"` // modes left out, each with why
	// RDM says what the file gave to know the fixture by over RDM: "" when nothing,
	// else "4F75:0301, personalities for 2 of 3 modes".
	RDM string `json:"rdm"`
}

// gdtfHex reads a GDTF hex value: "0x4F75", or the digits alone.
func gdtfHex(s string) (int, bool) {
	s = strings.TrimSpace(s)
	if len(s) > 2 && (s[:2] == "0x" || s[:2] == "0X") {
		s = s[2:]
	}
	n, err := strconv.ParseUint(s, 16, 32)
	return int(n), err == nil
}

// gdtfRDM reads the file's RDM details: the maker and model IDs, and for each DMX
// mode name the personality numbers that are it. A personality that is one mode in
// one software version and another mode in the next is left out, as the fixture's
// software version is not known when matching. ok is false when the file gives no
// maker ID (many carry 0x0 there).
func gdtfRDM(ft *gdtfNode) (maker, model int, modes map[string][]int, ok bool) {
	pr := ft.child("Protocols")
	if pr == nil {
		return
	}
	rdm := pr.child("FTRDM")
	if rdm == nil {
		return
	}
	maker, ok1 := gdtfHex(rdm.attr("ManufacturerID"))
	model, ok2 := gdtfHex(rdm.attr("DeviceModelID"))
	if !ok1 || !ok2 || maker < 1 || maker > 0xFFFF || model > 0xFFFF {
		return 0, 0, nil, false
	}
	is := map[int]string{} // personality → mode; "" once versions disagree
	var walk func(n *gdtfNode)
	walk = func(n *gdtfNode) {
		for i := range n.Children {
			c := &n.Children[i]
			if c.XMLName.Local == "DMXPersonality" {
				v, vok := gdtfHex(c.attr("Value"))
				mode := c.attr("DMXMode")
				if !vok || v < 1 || v > 255 || mode == "" {
					continue
				}
				if was, seen := is[v]; seen && was != mode {
					is[v] = ""
				} else {
					is[v] = mode
				}
			}
			walk(c)
		}
	}
	walk(rdm)
	modes = map[string][]int{}
	for v, mode := range is {
		if mode != "" {
			modes[mode] = append(modes[mode], v)
		}
	}
	for _, l := range modes {
		sort.Ints(l)
	}
	return maker, model, modes, true
}

// gdtfAttr maps a GDTF attribute to a channel type and a short name.
func gdtfAttr(a string) (typ, name string) {
	switch a {
	case "Dimmer":
		return "dimmer", "Dimmer"
	case "ColorAdd_R", "ColorRGB_Red":
		return "red", "Red"
	case "ColorAdd_G", "ColorRGB_Green":
		return "green", "Green"
	case "ColorAdd_B", "ColorRGB_Blue":
		return "blue", "Blue"
	case "ColorAdd_W":
		return "white", "White"
	case "ColorAdd_A":
		return "amber", "Amber"
	case "ColorAdd_L":
		return "lime", "Lime"
	case "ColorAdd_UV":
		return "uv", "UV"
	case "ColorAdd_WW":
		return "warm", "Warm white"
	case "ColorAdd_CW":
		return "cool", "Cool white"
	case "ColorSub_C", "ColorRGB_Cyan":
		return "cyan", "Cyan"
	case "ColorSub_M", "ColorRGB_Magenta":
		return "magenta", "Magenta"
	case "ColorSub_Y", "ColorRGB_Yellow":
		return "yellow", "Yellow"
	case "CTC", "CTO", "CTB":
		return "cct", a
	case "Pan":
		return "pan", "Pan"
	case "Tilt":
		return "tilt", "Tilt"
	case "Zoom":
		return "zoom", "Zoom"
	}
	if strings.HasPrefix(a, "Shutter") || strings.HasPrefix(a, "Strobe") {
		return "strobe", a
	}
	if a == "" || a == "NoFeature" {
		return "other", ""
	}
	return "other", a
}

// gdtfValue reads a DMX value "v/bytes" (a trailing "s" allowed) as the level of
// each of n channels, coarse first. "None" and anything unreadable give ok false.
func gdtfValue(s string, n int) (levels []int, ok bool) {
	s = strings.TrimSuffix(strings.TrimSpace(s), "s")
	v, b, found := strings.Cut(s, "/")
	val, err1 := strconv.ParseUint(v, 10, 64)
	bytesN, err2 := strconv.Atoi(b)
	if !found || err1 != nil || err2 != nil || bytesN < 1 || bytesN > 4 || n < 1 || n > 4 {
		return nil, false
	}
	// Scale to n bytes the way the spec says: shift, repeating the top bytes when widening.
	for bytesN > n {
		val >>= 8
		bytesN--
	}
	for bytesN < n {
		val = val<<8 | val>>(8*(uint(bytesN)-1))&0xFF
		bytesN++
	}
	levels = make([]int, n)
	for i := n - 1; i >= 0; i-- {
		levels[i] = int(val & 0xFF)
		val >>= 8
	}
	return levels, true
}

// gdtfGeometry answers, for a channel's geometry in a mode, the DMX offsets of each
// copy of it: one with offset 0 when it is part of the mode's own tree, one per
// GeometryReference when it sits in a geometry the mode only refers to.
type gdtfCopy struct {
	name   string
	offset map[string]int // DMX break → offset (1 = no move)
	last   int            // the last Break's offset, for DMXBreak "Overwrite"
	x, y   float64        // where the copy sits on the fixture, from its Position
}

// gdtfPosition answers the x and y a geometry's Position matrix moves it by:
// "{1,0,0,x}{0,1,0,y}{0,0,1,z}{0,0,0,1}".
func gdtfPosition(s string) (x, y float64) {
	rows := strings.Split(strings.Trim(strings.TrimSpace(s), "{}"), "}{")
	if len(rows) < 2 {
		return 0, 0
	}
	last := func(row string) float64 {
		f := strings.Split(row, ",")
		v, _ := strconv.ParseFloat(strings.TrimSpace(f[len(f)-1]), 64)
		return v
	}
	return last(rows[0]), last(rows[1])
}

// gdtfLines sorts positions along one axis into lines: values closer together
// than half an even spacing are the same line (files give 0.135 and 0.135313).
func gdtfLines(vals []float64) func(float64) int {
	s := append([]float64(nil), vals...)
	sort.Float64s(s)
	tol := (s[len(s)-1] - s[0]) / float64(2*len(s))
	var lines []float64
	for _, v := range s {
		if len(lines) == 0 || v-lines[len(lines)-1] > tol {
			lines = append(lines, v)
		}
	}
	return func(v float64) int {
		at := 0
		for i, l := range lines {
			if v >= l-tol {
				at = i
			}
		}
		return at
	}
}

// gdtfCells turns a mode's copies of one geometry (a panel's zones, a batten's
// pixels) into cells on a grid: columns left to right by x, rows top to bottom by
// y (up in the file), numbered in the file's order, each with its lowest channel.
// Nil when two land on one spot.
func gdtfCells(copies []gdtfCopy, first map[string]int) []ProfileCell {
	if len(copies) < 2 || len(copies) > 256 {
		return nil
	}
	xs, ys := make([]float64, len(copies)), make([]float64, len(copies))
	for i, c := range copies {
		xs[i], ys[i] = c.x, c.y
	}
	col, row := gdtfLines(xs), gdtfLines(ys)
	top := 0
	for _, y := range ys {
		top = max(top, row(y))
	}
	cells, seen := []ProfileCell{}, map[[2]int]bool{}
	for i, c := range copies {
		cell := ProfileCell{N: i + 1, X: col(c.x), Y: top - row(c.y), Channel: first[c.name]}
		if seen[[2]int{cell.X, cell.Y}] || cell.X > 31 || cell.Y > 31 || cell.Channel > 512 {
			return nil
		}
		seen[[2]int{cell.X, cell.Y}] = true
		cells = append(cells, cell)
	}
	return cells
}

func gdtfContains(n *gdtfNode, name string) bool {
	if n.attr("Name") == name {
		return true
	}
	for i := range n.Children {
		if gdtfContains(&n.Children[i], name) {
			return true
		}
	}
	return false
}

func gdtfRefs(n *gdtfNode, to string, out *[]gdtfCopy) {
	if n.XMLName.Local == "GeometryReference" && n.attr("Geometry") == to {
		c := gdtfCopy{name: n.attr("Name"), offset: map[string]int{}, last: 1}
		c.x, c.y = gdtfPosition(n.attr("Position"))
		for _, b := range n.all("Break") {
			off, err := strconv.Atoi(b.attr("DMXOffset"))
			if err != nil || off < 1 {
				off = 1
			}
			br := b.attr("DMXBreak")
			if br == "" {
				br = "1"
			}
			c.offset[br], c.last = off, off
		}
		*out = append(*out, c)
	}
	for i := range n.Children {
		gdtfRefs(&n.Children[i], to, out)
	}
}

func gdtfCopies(geometries, modeRoot *gdtfNode, geometry string) []gdtfCopy {
	one := []gdtfCopy{{offset: map[string]int{}, last: 1}}
	if geometries == nil || modeRoot == nil || geometry == "" || gdtfContains(modeRoot, geometry) {
		return one
	}
	for i := range geometries.Children {
		top := &geometries.Children[i]
		if top != modeRoot && gdtfContains(top, geometry) {
			var refs []gdtfCopy
			gdtfRefs(modeRoot, top.attr("Name"), &refs)
			if len(refs) > 0 {
				return refs
			}
		}
	}
	return one
}

func clip(s string, n int) string {
	r := []rune(strings.TrimSpace(s))
	if len(r) > n {
		r = r[:n]
	}
	return strings.TrimSpace(string(r))
}

// ReadGDTF reads a .gdtf file's bytes.
func ReadGDTF(file []byte) (*GDTFImport, error) {
	zr, err := zip.NewReader(bytes.NewReader(file), int64(len(file)))
	if err != nil {
		return nil, fmt.Errorf("not a GDTF file (it is not a zip): %v", err)
	}
	var desc []byte
	for _, f := range zr.File {
		if strings.EqualFold(f.Name, "description.xml") {
			rc, err := f.Open()
			if err != nil {
				return nil, fmt.Errorf("description.xml could not be opened: %v", err)
			}
			desc, err = io.ReadAll(io.LimitReader(rc, gdtfMaxXML+1))
			rc.Close()
			if err != nil {
				return nil, fmt.Errorf("description.xml could not be read: %v", err)
			}
			if len(desc) > gdtfMaxXML {
				return nil, fmt.Errorf("description.xml is larger than %d MB", gdtfMaxXML>>20)
			}
		}
	}
	if desc == nil {
		return nil, fmt.Errorf("not a GDTF file: there is no description.xml in it")
	}
	var root gdtfNode
	if err := xml.Unmarshal(desc, &root); err != nil {
		return nil, fmt.Errorf("description.xml could not be read: %v", err)
	}
	ft := root.child("FixtureType")
	if root.XMLName.Local != "GDTF" || ft == nil {
		return nil, fmt.Errorf("description.xml has no GDTF FixtureType in it")
	}
	fixture := ft.attr("LongName")
	if fixture == "" {
		fixture = ft.attr("Name")
	}
	if m := ft.attr("Manufacturer"); m != "" && !strings.Contains(strings.ToLower(fixture), strings.ToLower(m)) {
		fixture = m + " " + fixture
	}
	if fixture = clip(fixture, 200); fixture == "" {
		fixture = "GDTF fixture"
	}
	out := &GDTFImport{Fixture: fixture, Profiles: []Profile{}, Skipped: []string{}}
	modes := ft.child("DMXModes")
	if modes == nil || len(modes.all("DMXMode")) == 0 {
		return nil, fmt.Errorf("%s: the file has no DMX modes", fixture)
	}
	geometries := ft.child("Geometries")
	maker, model, rdmModes, hasRDM := gdtfRDM(ft)
	used := map[string]bool{}
	for mi, mode := range modes.all("DMXMode") {
		modeName := mode.attr("Name")
		if modeName == "" {
			modeName = "Mode " + strconv.Itoa(mi+1)
		}
		skip := func(why string) { out.Skipped = append(out.Skipped, modeName+": "+why) }
		var modeRoot *gdtfNode
		if geometries != nil {
			for i := range geometries.Children {
				if geometries.Children[i].attr("Name") == mode.attr("Geometry") {
					modeRoot = &geometries.Children[i]
				}
			}
		}
		chs := map[int]Channel{} // DMX address in the fixture → channel
		why, dimmer, breaks := "", false, false
		var cellCopies []gdtfCopy     // the geometry the mode has most copies of: its cells
		cellFirst := map[string]int{} // a copy's name → its lowest channel
		var dcs []*gdtfNode
		if list := mode.child("DMXChannels"); list != nil {
			dcs = list.all("DMXChannel")
		}
		for _, dc := range dcs {
			var offs []int
			for _, f := range strings.Split(dc.attr("Offset"), ",") {
				if n, err := strconv.Atoi(strings.TrimSpace(f)); err == nil && n >= 1 {
					offs = append(offs, n)
				}
			}
			if len(offs) == 0 { // a virtual channel: it has no DMX address
				continue
			}
			if len(offs) > 4 {
				offs = offs[:4]
			}
			br := dc.attr("DMXBreak")
			if br == "" {
				br = "1"
			}
			attr, fn, def := "", "", dc.attr("Default")
			if lc := dc.child("LogicalChannel"); lc != nil {
				attr = lc.attr("Attribute")
				if cf := lc.child("ChannelFunction"); cf != nil {
					fn = cf.attr("Name")
					if d := cf.attr("Default"); d != "" {
						def = d
					}
				}
				// InitialFunction "Geometry_Attribute.Attribute.Function name" picks another function's default.
				if want := dc.attr("InitialFunction"); want != "" {
					for _, l := range dc.all("LogicalChannel") {
						for _, cf := range l.all("ChannelFunction") {
							if strings.HasSuffix(want, "."+cf.attr("Name")) && cf.attr("Default") != "" && strings.Contains(want, "."+l.attr("Attribute")+".") {
								def = cf.attr("Default")
							}
						}
					}
				}
			}
			typ, name := gdtfAttr(attr)
			if name == "" {
				name = fn
			}
			dimmer = dimmer || typ == "dimmer"
			defaults, _ := gdtfValue(def, len(offs))
			highlight, hasHL := gdtfValue(dc.attr("Highlight"), len(offs))
			copies := gdtfCopies(geometries, modeRoot, dc.attr("Geometry"))
			if len(copies) > len(cellCopies) {
				cellCopies = copies
			}
			for ci, cp := range copies {
				move := 0
				if br == "Overwrite" {
					move = cp.last - 1
				} else if br != "1" {
					breaks = true
					continue
				} else if off, ok := cp.offset[br]; ok {
					move = off - 1
				}
				for bi, off := range offs {
					addr := off + move
					if at, ok := cellFirst[cp.name]; len(copies) > 1 && (!ok || addr < at) {
						cellFirst[cp.name] = addr
					}
					c := Channel{Name: name, Type: typ}
					if len(copies) > 1 {
						tag := cp.name
						if tag == "" {
							tag = strconv.Itoa(ci + 1)
						}
						c.Name = clip(name, 38-len([]rune(clip(tag, 16)))) + " " + clip(tag, 16)
					}
					if bi > 0 {
						// Our fine channel sits straight after its coarse one; any other byte is a channel of its own.
						if bi == 1 && off == offs[0]+1 {
							c.Fine = true
						} else {
							c.Type = "other"
						}
						c.Name = clip(c.Name, 35) + " fine"
					}
					if defaults != nil {
						c.Default = defaults[bi]
					}
					if hasHL && !c.Fine {
						v := highlight[bi]
						c.Highlight = &v
					}
					c.Name = clip(c.Name, 40)
					if addr > 512 {
						why = "its channels run past 512"
					} else if _, taken := chs[addr]; taken {
						why = fmt.Sprintf("two of its channels are both on DMX address %d", addr)
					} else {
						chs[addr] = c
					}
				}
			}
		}
		if breaks {
			why = "it uses more than one DMX break, and a profile here is one run of channels"
		}
		if why == "" && len(chs) == 0 {
			why = "it has no DMX channels"
		}
		if why != "" {
			skip(why)
			continue
		}
		last := 0
		for a := range chs {
			if a > last {
				last = a
			}
		}
		p := Profile{Channels: make([]Channel, last), Cells: gdtfCells(cellCopies, cellFirst)}
		for a := 1; a <= last; a++ {
			c, ok := chs[a]
			if !ok {
				c = Channel{Name: "Ch " + strconv.Itoa(a), Type: "other"} // an address the mode leaves unused
			}
			if c.Fine && !(a > 1 && !p.Channels[a-2].Fine && chs[a-1].Type == c.Type) {
				c.Fine, c.Type = false, "other"
			}
			// Without a dimmer, a colour's GDTF default (often full) would light the fixture the moment it is patched.
			if !dimmer && c.Type != "other" && c.Type != "pan" && c.Type != "tilt" && c.Type != "zoom" && c.Type != "strobe" && c.Type != "cct" {
				c.Default = 0
			}
			p.Channels[a-1] = c
		}
		// "<fixture> <mode>" in 80 characters, keeping the mode whole where it fits.
		mn := clip(modeName, 40)
		p.Name = clip(clip(fixture, 79-len([]rune(mn)))+" "+mn, 80)
		for n := 2; used[strings.ToLower(p.Name)]; n++ {
			tail := " (" + strconv.Itoa(n) + ")"
			p.Name = clip(p.Name, 80-len(tail)) + tail
		}
		if hasRDM {
			pers := rdmModes[mode.attr("Name")]
			if pers == nil {
				pers = []int{}
			}
			p.RDM = &ProfileRDM{ManufacturerID: maker, ModelID: model, Personalities: pers, Mode: clip(modeName, 200)}
		}
		if err := p.validate(); err != nil {
			skip(err.Error())
			continue
		}
		used[strings.ToLower(p.Name)] = true
		out.Profiles = append(out.Profiles, p)
	}
	sort.SliceStable(out.Profiles, func(i, j int) bool { return len(out.Profiles[i].Channels) < len(out.Profiles[j].Channels) })
	if hasRDM {
		with := 0
		for _, p := range out.Profiles {
			if len(p.RDM.Personalities) > 0 {
				with++
			}
		}
		out.RDM = fmt.Sprintf("%04X:%04X, personality known for %d of %d", maker, model, with, len(out.Profiles))
	}
	if len(out.Profiles) == 0 {
		return nil, fmt.Errorf("%s: no mode could be used (%s)", fixture, strings.Join(out.Skipped, "; "))
	}
	return out, nil
}
