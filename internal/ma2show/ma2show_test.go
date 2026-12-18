package ma2show

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"math"
	"testing"
)

// A made-up show file, built the way the reader expects one: two fixture types, a
// patch layer with a dimmer and a two-cell pixel fixture with a master, and a layout
// with a text box, the pixel fixture's cells and the dimmer.
type build struct{ b []byte }

func (w *build) u32(v uint32)  { w.b = binary.LittleEndian.AppendUint32(w.b, v) }
func (w *build) f32(v float32) { w.u32(math.Float32bits(v)) }
func (w *build) zero(n int)    { w.b = append(w.b, make([]byte, n)...) }
func (w *build) str(s string)  { w.u32(uint32(len(s))); w.b = append(w.b, s...) }
func (w *build) at() int       { return len(w.b) }
func (w *build) set(o int, v uint32) {
	binary.LittleEndian.PutUint32(w.b[o:], v)
}

// head writes a patch record's header and answers where its "next" offset is.
func (w *build) head(typ uint32, flags byte) int {
	o := w.at()
	w.u32(typ)
	w.u32(0)
	w.zero(14)
	w.b = append(w.b, 1, flags)
	w.zero(12)
	return o + 4
}

func (w *build) fixType(name, mode string) int {
	next := w.head(recType, 0x98)
	w.str(name)
	w.str("short")
	w.str("someone")
	w.str("Maker")
	w.str(mode)
	w.zero(40)
	return next
}

// sub writes one sub-fixture: the number layouts know it by, its DMX address from 0,
// its type and whether it is the fixture's master, and its channel count.
func (w *build) sub(id uint32, addr int32, typ uint32, master bool, channels uint32) int {
	next := w.head(recSub, 0x98)
	w.u32(0) // no name
	w.u32(144)
	w.u32(id)
	w.u32(id)
	w.zero(140)
	w.u32(uint32(addr))
	if master {
		w.u32(typ | 1<<16)
	} else {
		w.u32(typ)
	}
	w.u32(typ)
	w.zero(12)
	w.u32(channels)
	return next
}

func (w *build) element(flags uint32, x, y, wd, h float32, label string) {
	w.u32(0x30)
	w.u32(flags)
	w.f32(x)
	w.f32(y)
	w.f32(wd)
	w.f32(h)
	w.zero(8)
	w.u32(0xffffffff)
	w.u32(0xffffffff)
	w.zero(12)
	w.str(label)
}

func testShow() []byte {
	w := &build{}
	w.b = append(w.b, "MA DATA\x00"...)
	w.zero(56)

	n := w.fixType("Universal Attributes", "")
	w.set(n, uint32(w.at()))
	n = w.fixType("Dimmer", "8 Bit")
	w.set(n, uint32(w.at()))
	n = w.fixType("Pixel Bar", "Mode 2 - two cells")
	w.set(n, uint32(w.at()))
	w.zero(16)

	// The layer: universe 3.
	layerNext := w.head(recLayer, 0x80)
	w.str("Univ 3 - Bars")
	w.u32(12)
	w.u32(2) // the two numbers differ in a show whose layers were deleted and added
	w.u32(1)
	w.zero(12)
	w.u32(2)

	fx := w.head(recFixture, 0x80)
	w.str("Dim 1")
	w.u32(48)
	w.u32(0) // no fixture ID
	w.u32(7) // channel 7
	w.zero(48)
	w.u32(1)
	w.sub(10, 2*512+100, 1, false, 1) // 3.101
	w.set(fx, uint32(w.at()))

	fx = w.head(recFixture, 0x80)
	w.str("Bar 1")
	w.u32(48)
	w.u32(3001)
	w.u32(3001)
	w.zero(48)
	w.u32(3)
	s := w.sub(11, 2*512+0, 2, false, 4) // 3.1
	w.set(s, uint32(w.at()))
	s = w.sub(12, 2*512+4, 2, false, 4) // 3.5
	w.set(s, uint32(w.at()))
	w.sub(13, 2*512+8, 2, true, 2) // 3.9, the master
	w.set(fx, 0)
	w.set(layerNext, uint32(w.at()))
	w.zero(32)

	// The layout.
	o := w.at()
	w.u32(recLayout)
	next := w.at()
	w.u32(0)
	w.zero(0x3c - 8)
	w.str("Front truss")
	ids := []uint32{11, 12, 13, 10}
	w.u32(uint32(len(ids)))
	for _, id := range ids {
		w.u32(id)
	}
	w.zero(8)
	w.u32(1)
	w.u32(0xec)
	link := w.at()
	w.u32(0)
	w.zero(0x64 - 20)
	w.u32(1) // one box
	w.element(0x00070000, 0, 0, 10, 4, "Truss")
	w.zero(8)
	w.u32(uint32(len(ids)))
	pos := [][4]float32{{1, 2, 1, 1}, {2, 2, 1, 1}, {9, 9, 1, 1}, {5, 2, 1, 1}}
	for i, id := range ids {
		label := ""
		if i == 3 {
			label = "Dim"
		}
		w.element(0x08810100, pos[i][0], pos[i][1], pos[i][2], pos[i][3], label)
		w.u32(0xffffffff)
		w.u32(0)
		w.u32(8)
		w.u32(id)
		w.u32(0)
	}
	end := uint32(w.at())
	w.set(next, end)
	w.set(link, end)
	w.zero(64)
	_ = o
	return w.b
}

func TestParse(t *testing.T) {
	s, err := Parse(testShow())
	if err != nil {
		t.Fatal(err)
	}
	if len(s.Fixtures) != 2 {
		t.Fatalf("fixtures: %+v", s.Fixtures)
	}
	dim, bar := s.Fixtures[0], s.Fixtures[1]
	if dim.Name != "Dim 1" || dim.FixID != 0 || dim.ChanID != 7 || dim.Universe != 3 || dim.Address != 101 || dim.Type != "Dimmer" || dim.Mode != "8 Bit" || dim.Subs != 1 || dim.Layer != "Univ 3 - Bars" {
		t.Errorf("dimmer: %+v", dim)
	}
	if bar.Name != "Bar 1" || bar.FixID != 3001 || bar.Universe != 3 || bar.Address != 1 || bar.Type != "Pixel Bar" || bar.Subs != 3 || bar.Channels != 10 {
		t.Errorf("bar: %+v", bar)
	}
	if len(s.Layouts) != 1 {
		t.Fatalf("layouts: %+v", s.Layouts)
	}
	l := s.Layouts[0]
	if l.Name != "Front truss" || l.Number != 1 || l.Listed != 4 || l.Partial || len(l.Cells) != 4 {
		t.Fatalf("layout: %+v", l)
	}
	want := []Cell{
		{Fixture: 1, Sub: 1, Channel: 1, X: 1, Y: 2, W: 1, H: 1},
		{Fixture: 1, Sub: 2, Channel: 5, X: 2, Y: 2, W: 1, H: 1},
		{Fixture: 1, Sub: 3, Channel: 9, Control: true, X: 9, Y: 9, W: 1, H: 1},
		{Fixture: 0, X: 5, Y: 2, W: 1, H: 1, Label: "Dim"},
	}
	for i, c := range l.Cells {
		if c != want[i] {
			t.Errorf("cell %d: %+v, want %+v", i, c, want[i])
		}
	}
}

func TestReadGzip(t *testing.T) {
	var z bytes.Buffer
	g := gzip.NewWriter(&z)
	g.Write(testShow())
	g.Close()
	for name, file := range map[string][]byte{"gzip": z.Bytes(), "plain": testShow()} {
		s, err := Read(bytes.NewReader(file))
		if err != nil || len(s.Fixtures) != 2 || len(s.Layouts) != 1 {
			t.Errorf("%s: %v %+v", name, err, s)
		}
	}
}

func TestNotAShow(t *testing.T) {
	for name, file := range map[string][]byte{
		"empty":    nil,
		"xml":      []byte(`<?xml version="1.0"?><MA><Layout name="x"/></MA>`),
		"bad gzip": {0x1f, 0x8b, 1, 2, 3},
		"no patch": append([]byte("MA DATA\x00"), make([]byte, 200)...),
	} {
		if _, err := Read(bytes.NewReader(file)); err == nil {
			t.Errorf("%s: read without an error", name)
		}
	}
}

// A show file cut short anywhere, or with any one byte changed, must never make the
// reader panic or read outside the file.
func TestDamagedFiles(t *testing.T) {
	whole := testShow()
	for n := 0; n < len(whole); n++ {
		Parse(whole[:n])
	}
	for i := 0; i < len(whole); i++ {
		for _, v := range []byte{0x00, 0x7f, 0xff} {
			d := bytes.Clone(whole)
			d[i] = v
			Parse(d)
		}
	}
}

// A layout whose elements stop making sense part way says so and keeps what it read.
func TestPartialLayout(t *testing.T) {
	d := testShow()
	// Break the third fixture element's length: the last 0x30 before the master's position.
	i := bytes.LastIndex(d, binary.LittleEndian.AppendUint32(binary.LittleEndian.AppendUint32(nil, 0x30), 0x08810100))
	i = bytes.LastIndex(d[:i], binary.LittleEndian.AppendUint32(binary.LittleEndian.AppendUint32(nil, 0x30), 0x08810100))
	d[i] = 0x31
	s, err := Parse(d)
	if err != nil {
		t.Fatal(err)
	}
	if l := s.Layouts[0]; !l.Partial || len(l.Cells) != 2 || l.Listed != 4 {
		t.Errorf("layout: %+v", l)
	}
}
