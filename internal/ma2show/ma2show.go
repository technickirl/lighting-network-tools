// Package ma2show reads the patch and the layouts out of a grandMA2 show file
// (the .show.gz a console or onPC saves), so a layout can be brought into the tool
// without exporting it on a console first.
//
// The format is the console's own and is not published. What is here was worked out
// from show files, so the reader trusts nothing: every offset and count is checked
// against the file, a record that does not look right is left out, and a layout that
// could not be followed to its end says so (Layout.Partial). It never writes a show
// file.
//
// The file is gzip around one block that starts "MA DATA". Inside, objects are
// records that begin with a type number and the file offset of the next record, all
// little-endian:
//
//	0x23 fixture type   name at +0x24, then short name, a second name, maker and mode.
//	                    A fixture names its type by its place in this chain, from 0.
//	0x2c patch layer    name at +0x24, then 12 bytes of body, a count, its fixtures.
//	0x2d fixture        name, 48 bytes of body, a count, its sub-fixtures. The two
//	                    numbers before the body are the fixture ID and the channel ID.
//	0x2e sub-fixture    144 bytes of body whose last four are the DMX address (from 0,
//	                    universe × 512 + address), then the type number; a high word
//	                    there marks the fixture's master (a pixel fixture's control cell).
//	                    The first number before the body is what layouts name it by.
//	0x4b layout         name at +0x3c, the sub-fixtures on it, a 0x64 byte header, then
//	                    boxes and after them one element per sub-fixture: x, y, width
//	                    and height as float32, a label, and the sub-fixture's number.
package ma2show

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"sort"
	"strings"
	"unicode/utf8"
)

// MaxFile is the most a show file may unpack to. A big show is tens of megabytes.
const MaxFile = 512 << 20

const (
	recType    = 0x23
	recLayer   = 0x2c
	recFixture = 0x2d
	recSub     = 0x2e
	recLayout  = 0x4b

	maxName     = 128
	maxFixtures = 100000 // in one layer, and sub-fixtures in one layout
	maxSubs     = 4096   // sub-fixtures of one fixture
	maxTypes    = 10000
)

// ErrNotShow is what Read and Parse answer for a file that is not a grandMA2 show.
var ErrNotShow = errors.New("it is not a grandMA2 show file")

// Fixture is one line of the patch.
type Fixture struct {
	Layer    string `json:"layer"`
	Name     string `json:"name"`
	FixID    int    `json:"fixId"`              // 0 when it only has a channel ID
	ChanID   int    `json:"chanId"`             // 0 when it only has a fixture ID
	Universe int    `json:"universe"`           // from 1; 0 when not patched
	Address  int    `json:"address"`            // 1 to 512; 0 when not patched
	Type     string `json:"type,omitempty"`     // the fixture type's name on the console
	Mode     string `json:"mode,omitempty"`     // and its mode
	Subs     int    `json:"subs"`               // how many sub-fixtures it has, 1 for a plain fixture
	Channels int    `json:"channels,omitempty"` // for a fixture with sub-fixtures, an estimate of the addresses it takes (see footprint); else 0
}

// Cell is one element of a layout: a fixture, or one sub-fixture of it, and where
// the console draws it. X and Y are the console's own numbers, Y growing downwards.
type Cell struct {
	Fixture int     `json:"f"`                 // index into Show.Fixtures
	Sub     int     `json:"sub"`               // from 1 in the fixture's own order; 0 for a fixture without sub-fixtures
	Control bool    `json:"control,omitempty"` // the fixture's master, not a light of its own
	Channel int     `json:"channel,omitempty"` // the sub-fixture's first channel within the fixture, from 1; 0 when not known
	X       float64 `json:"x"`
	Y       float64 `json:"y"`
	W       float64 `json:"w"`
	H       float64 `json:"h"`
	Label   string  `json:"label,omitempty"`
}

// Layout is one layout of the show's layout pool.
type Layout struct {
	Number  int    `json:"number"` // its place in the file, from 1: the order of the pool, not the pool's own numbers
	Name    string `json:"name"`
	Cells   []Cell `json:"cells"`
	Listed  int    `json:"listed"`            // sub-fixtures the layout says it has
	Partial bool   `json:"partial,omitempty"` // true when not all of them could be read
}

// Show is what was read.
type Show struct {
	Fixtures []Fixture `json:"fixtures"`
	Layouts  []Layout  `json:"layouts"`
}

// Read takes a show file as saved (.show.gz) or already unpacked (.show).
func Read(r io.Reader) (*Show, error) {
	head := make([]byte, 2)
	n, _ := io.ReadFull(r, head)
	r = io.MultiReader(bytes.NewReader(head[:n]), r)
	if n == 2 && head[0] == 0x1f && head[1] == 0x8b {
		z, err := gzip.NewReader(r)
		if err != nil {
			return nil, ErrNotShow
		}
		defer z.Close()
		r = z
	}
	d, err := io.ReadAll(io.LimitReader(r, MaxFile+1))
	if err != nil && len(d) < 8 {
		return nil, ErrNotShow
	}
	if len(d) > MaxFile {
		return nil, fmt.Errorf("the show file unpacks to more than %d MB", MaxFile>>20)
	}
	// A file cut short still has its patch and often its layouts: read what is there.
	return Parse(d)
}

// Parse reads an unpacked show file.
func Parse(d []byte) (*Show, error) {
	if len(d) < 64 || !bytes.HasPrefix(d, []byte("MA DATA\x00")) {
		return nil, ErrNotShow
	}
	p := &parser{d: d, subs: map[uint32]subRef{}}
	p.readTypes()
	p.readPatch()
	if len(p.show.Fixtures) == 0 {
		return nil, errors.New("no patch was found in it: the show may be from a version of grandMA2 this tool cannot read")
	}
	p.readLayouts()
	return &p.show, nil
}

type subRef struct {
	fixture int
	sub     int // from 1; 0 when the fixture has one sub-fixture
	control bool
	channel int
}

type fixType struct{ name, mode string }

type parser struct {
	d     []byte
	types []fixType
	subs  map[uint32]subRef
	show  Show
}

func (p *parser) has(o, n int) bool { return o >= 0 && n >= 0 && o <= len(p.d)-n }

// u32 answers 0 for an offset outside the file; callers check with has first where 0 would pass.
func (p *parser) u32(o int) uint32 {
	if !p.has(o, 4) {
		return 0
	}
	return binary.LittleEndian.Uint32(p.d[o:])
}

func (p *parser) f32(o int) float64 { return float64(math.Float32frombits(p.u32(o))) }

// str reads a length and that many bytes of text at o, and answers where it ends.
func (p *parser) str(o, max int) (string, int, bool) {
	if !p.has(o, 4) {
		return "", o, false
	}
	n := int(p.u32(o))
	if n > max || !p.has(o+4, n) {
		return "", o, false
	}
	b := p.d[o+4 : o+4+n]
	for _, c := range b {
		if c < 0x20 && c != '\t' {
			return "", o, false
		}
	}
	return text(b), o + 4 + n, true
}

// text is the console's text as UTF-8: it writes Latin-1 for anything above ASCII.
func text(b []byte) string {
	if utf8.Valid(b) {
		return string(b)
	}
	r := make([]rune, len(b))
	for i, c := range b {
		r[i] = rune(c)
	}
	return string(r)
}

// candidates answers every offset where a record of that type could start: the type
// number, then an offset inside the file.
func (p *parser) candidates(typ uint32) []int {
	var out []int
	pat := []byte{byte(typ), byte(typ >> 8), 0, 0}
	for at := 0; ; {
		i := bytes.Index(p.d[at:], pat)
		if i < 0 {
			return out
		}
		o := at + i
		at = o + 1
		if p.has(o, 0x28) && int(p.u32(o+4)) < len(p.d) {
			out = append(out, o)
		}
	}
}

// named says whether the record at o has the header of a patch object with a name.
func (p *parser) named(o int) bool {
	return p.has(o, 0x28) && p.d[o+0x16]&1 == 1 && p.d[o+0x17]&0x80 != 0
}

// body reads what follows a patch record's header: its name (when it has one), the
// length of its body, and the two numbers before the body.
type record struct {
	name string
	a, b uint32
	body int // where the body starts
	size int
	end  int // just past the body
}

func (p *parser) record(o int, typ uint32) (record, bool) {
	var r record
	if !p.has(o, 0x28) || p.u32(o) != typ || p.d[o+0x17]&0x80 == 0 {
		return r, false
	}
	at := o + 0x24
	if p.d[o+0x16]&1 == 1 {
		var ok bool
		if r.name, at, ok = p.str(at, maxName); !ok {
			return r, false
		}
	}
	if !p.has(at, 12) {
		return r, false
	}
	r.size = int(p.u32(at))
	r.a, r.b = p.u32(at+4), p.u32(at+8)
	r.body = at + 12
	if r.size > 1<<16 || !p.has(r.body, r.size) {
		return r, false
	}
	r.end = r.body + r.size
	return r, true
}

// readTypes follows the chain of fixture types from the first one in the file.
func (p *parser) readTypes() {
	read := func(o int) (fixType, bool) {
		var t fixType
		if p.u32(o) != recType || !p.named(o) {
			return t, false
		}
		name, at, ok := p.str(o+0x24, maxName)
		if !ok || name == "" {
			return t, false
		}
		t.name = name
		// Short name, a second name, the maker, the mode. Only the mode is kept.
		var s string
		for i := 0; i < 4; i++ {
			if s, at, ok = p.str(at, maxName); !ok {
				return t, true
			}
		}
		t.mode = s
		return t, true
	}
	for _, o := range p.candidates(recType) {
		// The first of the chain is found by its plain header; later ones may carry a date there.
		if _, ok := read(o); !ok || !allZero(p.d[o+8:o+0x16]) {
			continue
		}
		seen := map[int]bool{}
		for len(p.types) < maxTypes && !seen[o] {
			t, ok := read(o)
			if !ok {
				break
			}
			seen[o] = true
			p.types = append(p.types, t)
			o = int(p.u32(o + 4))
		}
		return
	}
}

func allZero(b []byte) bool {
	for _, c := range b {
		if c != 0 {
			return false
		}
	}
	return true
}

func (p *parser) readPatch() {
	type layer struct {
		number uint32
		at     int
		fx     []Fixture
		subs   [][]subRef
		ids    [][]uint32
	}
	var layers []layer
	for _, o := range p.candidates(recLayer) {
		if !p.named(o) {
			continue
		}
		r, ok := p.record(o, recLayer)
		// The two numbers before a layer's body are usually the same, but not in a show whose
		// layers have been deleted and added: nothing may rely on it.
		if !ok || r.size != 12 || r.name == "" || !p.has(r.end, 4) {
			continue
		}
		n := int(p.u32(r.end))
		if n > maxFixtures || (n > 0 && p.u32(r.end+4) != recFixture) {
			continue
		}
		l := layer{number: r.a, at: o}
		at := r.end + 4
		for i := 0; i < n; i++ {
			fx, refs, ids, next, ok := p.fixture(at, r.name)
			if !ok {
				break
			}
			l.fx, l.subs, l.ids = append(l.fx, fx), append(l.subs, refs), append(l.ids, ids)
			if at = next; at == 0 {
				break
			}
		}
		layers = append(layers, l)
	}
	sort.SliceStable(layers, func(i, j int) bool {
		if layers[i].number != layers[j].number {
			return layers[i].number < layers[j].number
		}
		return layers[i].at < layers[j].at
	})
	for _, l := range layers {
		for i, fx := range l.fx {
			n := len(p.show.Fixtures)
			for j, ref := range l.subs[i] {
				if _, dup := p.subs[l.ids[i][j]]; dup {
					continue
				}
				ref.fixture = n
				p.subs[l.ids[i][j]] = ref
			}
			p.show.Fixtures = append(p.show.Fixtures, fx)
		}
	}
}

// fixture reads the fixture record at o with its sub-fixtures, and answers the
// offset of the record after it.
func (p *parser) fixture(o int, layer string) (fx Fixture, refs []subRef, ids []uint32, next int, ok bool) {
	r, ok := p.record(o, recFixture)
	if !ok || !p.named(o) || !p.has(r.end, 4) {
		return fx, nil, nil, 0, false
	}
	next = int(p.u32(o + 4))
	fx = Fixture{Layer: layer, Name: r.name, FixID: int(r.a), ChanID: int(r.b)}
	n := int(p.u32(r.end))
	if n > maxSubs {
		return fx, nil, nil, 0, false
	}
	first := -1
	var spans []span
	at := r.end + 4
	for j := 0; j < n; j++ {
		s, ok := p.record(at, recSub)
		if !ok || s.size < 8 || !p.has(s.end, 24) {
			break
		}
		addr := int(int32(p.u32(s.end - 4)))
		typ := p.u32(s.end)
		ref := subRef{sub: j + 1, control: typ>>16 != 0}
		if addr >= 0 && addr < 64000*512 {
			if first < 0 {
				first = addr
				fx.Universe, fx.Address = addr/512+1, addr%512+1
			}
			if d := addr - first; d >= 0 && d < 512 {
				ref.channel = d + 1
				spans = append(spans, span{d, int(p.u32(s.end + 20)), ref.control})
			}
		}
		if j == 0 {
			if t := int(typ & 0xffff); t < len(p.types) {
				fx.Type, fx.Mode = p.types[t].name, p.types[t].mode
			}
		}
		refs, ids = append(refs, ref), append(ids, s.a)
		if at = int(p.u32(at + 4)); at == 0 {
			break
		}
	}
	fx.Subs = len(refs)
	if len(refs) == 1 {
		refs[0].sub, refs[0].channel = 0, 0
	}
	if len(refs) > 1 && len(spans) == len(refs) {
		fx.Channels = footprint(spans)
	}
	return fx, refs, ids, next, len(refs) > 0
}

// span is one sub-fixture's place in its fixture: its first channel from 0, how many
// channels its record counts (a 16 bit channel counts once but takes two addresses),
// and whether it is the fixture's master.
type span struct {
	at, channels int
	control      bool
}

// footprint works out how many addresses a fixture with sub-fixtures takes. Each
// sub-fixture runs to the next one's first channel. The last has no next: if it is a
// cell like the others it is taken to be as long as the cell before it, else as long
// as its channel count. So it is an estimate, right when the last sub-fixture has no
// 16 bit channels or is a cell like the rest. 0 when it does not fit a universe.
func footprint(s []span) int {
	sort.SliceStable(s, func(i, j int) bool { return s[i].at < s[j].at })
	last := s[len(s)-1]
	n := last.channels
	if !last.control {
		for i := len(s) - 2; i >= 0; i-- {
			if !s[i].control && s[i+1].at > s[i].at {
				n = max(n, s[i+1].at-s[i].at)
				break
			}
		}
	}
	if n < 1 || last.at+n > 512 {
		return 0
	}
	return last.at + n
}

func (p *parser) readLayouts() {
	for _, o := range p.candidates(recLayout) {
		if l, ok := p.layout(o); ok {
			l.Number = len(p.show.Layouts) + 1
			p.show.Layouts = append(p.show.Layouts, l)
		}
	}
}

func (p *parser) layout(o int) (Layout, bool) {
	var l Layout
	if !p.has(o, 0x40) {
		return l, false
	}
	next := p.u32(o + 4)
	name, at, ok := p.str(o+0x3c, maxName)
	if !ok || strings.TrimSpace(name) == "" || !p.has(at, 4) {
		return l, false
	}
	n := int(p.u32(at))
	q := at + 4 + 4*n
	// After the list of sub-fixtures comes the record of the layout's drawing, which
	// names the same next record: that is how a layout is told from a chance 0x4b.
	if n > maxFixtures || !p.has(q, 0x6c) || p.u32(q+8) != 1 || p.u32(q+12) != 0xec || p.u32(q+16) != next {
		return l, false
	}
	l.Name, l.Listed = strings.TrimSpace(name), n
	listed := make(map[uint32]bool, n)
	for i := 0; i < n; i++ {
		listed[p.u32(at+4+4*i)] = true
	}
	// Boxes and text first: skipped, the tool's layouts have none.
	at = q + 0x64
	boxes := int(p.u32(at))
	at += 4
	for i := 0; i < boxes; i++ {
		end, ok := p.element(at)
		if !ok || boxes > maxFixtures {
			l.Partial = n > 0
			return l, true
		}
		at = end + 8
	}
	if !p.has(at, 4) {
		l.Partial = n > 0
		return l, true
	}
	count := int(p.u32(at))
	at += 4
	used := map[uint32]bool{}
	for i := 0; i < count && count <= maxFixtures; i++ {
		end, ok := p.element(at)
		// A fixture's element ends with ff ff ff ff, 0, 8, and the sub-fixture it is.
		if !ok || !p.has(end, 20) || p.u32(end) != 0xffffffff || p.u32(end+8) != 8 {
			break
		}
		id := p.u32(end + 12)
		label, _, _ := p.str(at+52, 255)
		c := Cell{X: p.f32(at + 8), Y: p.f32(at + 12), W: p.f32(at + 16), H: p.f32(at + 20), Label: label}
		at = end + 20
		ref, known := p.subs[id]
		if !known || !listed[id] || used[id] || !finite(c.X, c.Y, c.W, c.H) {
			continue
		}
		used[id] = true
		c.Fixture, c.Sub, c.Control, c.Channel = ref.fixture, ref.sub, ref.control, ref.channel
		l.Cells = append(l.Cells, c)
	}
	l.Partial = len(l.Cells) < n
	return l, true
}

// element checks the layout element at o (a length of 0x30, 48 bytes, then a label)
// and answers where its label ends.
func (p *parser) element(o int) (int, bool) {
	if !p.has(o, 56) || p.u32(o) != 0x30 {
		return 0, false
	}
	_, end, ok := p.str(o+52, 255)
	return end, ok
}

func finite(v ...float64) bool {
	for _, x := range v {
		if math.IsNaN(x) || math.IsInf(x, 0) || math.Abs(x) > 1e6 {
			return false
		}
	}
	return true
}
