package sacn

import (
	"archive/zip"
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

// A made-up fixture: a wash with three modes, and a four-cell batten whose cells
// are one geometry referenced four times.
const testGDTF = `<?xml version="1.0" encoding="UTF-8"?>
<GDTF DataVersion="1.2">
 <FixtureType Name="Test Wash" LongName="Test Wash 400" Manufacturer="Acme">
  <Geometries>
   <Geometry Name="Base"><Axis Name="Yoke"><Beam Name="Head"/></Axis></Geometry>
   <Geometry Name="Bar">
    <GeometryReference Name="Cell 1" Geometry="Pixel" Position="{1.0,0,0,0.100}{0,1,0,0}{0,0,1,0}{0,0,0,1}"><Break DMXBreak="1" DMXOffset="2"/></GeometryReference>
    <GeometryReference Name="Cell 2" Geometry="Pixel" Position="{1.0,0,0,-0.1003}{0,1,0,0}{0,0,1,0}{0,0,0,1}"><Break DMXBreak="1" DMXOffset="5"/></GeometryReference>
   </Geometry>
   <Beam Name="Pixel"/>
  </Geometries>
  <DMXModes>
   <DMXMode Name="Basic" Geometry="Base">
    <DMXChannels>
     <DMXChannel DMXBreak="1" Offset="1" Highlight="255/1" Geometry="Head"><LogicalChannel Attribute="Dimmer"><ChannelFunction Name="Dimmer 1" Default="0/1"/></LogicalChannel></DMXChannel>
     <DMXChannel DMXBreak="1" Offset="2" Highlight="None" Geometry="Head"><LogicalChannel Attribute="ColorAdd_R"><ChannelFunction Name="R" Default="255/1"/></LogicalChannel></DMXChannel>
     <DMXChannel DMXBreak="1" Offset="3,4" Highlight="None" Geometry="Yoke"><LogicalChannel Attribute="Pan"><ChannelFunction Name="Pan" Default="32768/2"/></LogicalChannel></DMXChannel>
     <DMXChannel DMXBreak="1" Offset="6" Highlight="None" Geometry="Base" InitialFunction="Base_Control1.Control1.Lamp on"><LogicalChannel Attribute="Control1"><ChannelFunction Name="Idle" Default="0/1"/><ChannelFunction Name="Lamp on" Default="200/1"/></LogicalChannel></DMXChannel>
     <DMXChannel DMXBreak="1" Offset="" Geometry="Base"><LogicalChannel Attribute="Virtual"><ChannelFunction Name="V"/></LogicalChannel></DMXChannel>
    </DMXChannels>
   </DMXMode>
   <DMXMode Name="Cells" Geometry="Bar">
    <DMXChannels>
     <DMXChannel DMXBreak="1" Offset="1" Geometry="Bar"><LogicalChannel Attribute="Shutter1Strobe"><ChannelFunction Name="Strobe" Default="0/1"/></LogicalChannel></DMXChannel>
     <DMXChannel DMXBreak="Overwrite" Offset="1" Geometry="Pixel"><LogicalChannel Attribute="ColorAdd_R"><ChannelFunction Name="R" Default="255/1"/></LogicalChannel></DMXChannel>
     <DMXChannel DMXBreak="Overwrite" Offset="2" Geometry="Pixel"><LogicalChannel Attribute="ColorAdd_G"><ChannelFunction Name="G" Default="255/1"/></LogicalChannel></DMXChannel>
     <DMXChannel DMXBreak="Overwrite" Offset="3" Geometry="Pixel"><LogicalChannel Attribute="ColorAdd_B"><ChannelFunction Name="B" Default="255/1"/></LogicalChannel></DMXChannel>
    </DMXChannels>
   </DMXMode>
   <DMXMode Name="Two breaks" Geometry="Base">
    <DMXChannels>
     <DMXChannel DMXBreak="1" Offset="1" Geometry="Base"><LogicalChannel Attribute="Dimmer"><ChannelFunction Name="D"/></LogicalChannel></DMXChannel>
     <DMXChannel DMXBreak="2" Offset="1" Geometry="Base"><LogicalChannel Attribute="Zoom"><ChannelFunction Name="Z"/></LogicalChannel></DMXChannel>
    </DMXChannels>
   </DMXMode>
  </DMXModes>
  <Protocols>
   <FTRDM ManufacturerID="0x7A70" DeviceModelID="0x0041">
    <SoftwareVersionID Value="0x1"><DMXPersonality Value="0x1" DMXMode="Basic"/><DMXPersonality Value="0x2" DMXMode="Cells"/><DMXPersonality Value="0x3" DMXMode="Cells"/></SoftwareVersionID>
    <SoftwareVersionID Value="0x2"><DMXPersonality Value="0x1" DMXMode="Basic"/><DMXPersonality Value="0x2" DMXMode="Cells"/><DMXPersonality Value="0x3" DMXMode="Basic"/></SoftwareVersionID>
   </FTRDM>
  </Protocols>
 </FixtureType>
</GDTF>`

func gdtfZip(t *testing.T, name, body string) []byte {
	t.Helper()
	var b bytes.Buffer
	z := zip.NewWriter(&b)
	w, err := z.Create(name)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = w.Write([]byte(body))
	if err := z.Close(); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestReadGDTF(t *testing.T) {
	g, err := ReadGDTF(gdtfZip(t, "description.xml", testGDTF))
	if err != nil {
		t.Fatal(err)
	}
	if g.Fixture != "Acme Test Wash 400" || len(g.Profiles) != 2 || len(g.Skipped) != 1 || !strings.Contains(g.Skipped[0], "Two breaks: it uses more than one DMX break") {
		t.Fatalf("%q, %d profiles, skipped %v", g.Fixture, len(g.Profiles), g.Skipped)
	}
	basic, cells := g.Profiles[0], g.Profiles[1]
	if basic.Name != "Acme Test Wash 400 Basic" || len(basic.Channels) != 6 {
		t.Fatalf("basic: %q %d", basic.Name, len(basic.Channels))
	}
	type want struct {
		name, typ string
		def, hl   int
		fine      bool
	}
	for i, w := range []want{
		{"Dimmer", "dimmer", 0, 255, false},
		{"Red", "red", 255, 255, false}, // GDTF Highlight None: the type's usual level
		{"Pan", "pan", 128, -1, false},
		{"Pan fine", "pan", 0, -1, true},
		{"Ch 5", "other", 0, -1, false}, // an address the mode leaves out
		{"Control1", "other", 200, -1, false},
	} {
		c := basic.Channels[i]
		if c.Name != w.name || c.Type != w.typ || c.Default != w.def || *c.Highlight != w.hl || c.Fine != w.fine {
			t.Errorf("basic channel %d: %+v (highlight %d), want %+v", i+1, c, *c.Highlight, w)
		}
	}
	// Strobe on 1, then two cells of R, G, B at the offsets their references give. No dimmer: colours start at 0.
	names := []string{}
	for _, c := range cells.Channels {
		names = append(names, c.Name+"/"+c.Type)
		if c.Default != 0 {
			t.Errorf("%s: default %d in a mode with no dimmer", c.Name, c.Default)
		}
	}
	if got := strings.Join(names, ","); got != "Shutter1Strobe/strobe,Red Cell 1/red,Green Cell 1/green,Blue Cell 1/blue,Red Cell 2/red,Green Cell 2/green,Blue Cell 2/blue" {
		t.Errorf("cells: %s", got)
	}

	for body, why := range map[string]string{
		"<GDTF><FixtureType Name='X'/></GDTF>": "no DMX modes",
		"<nope/>":                              "no GDTF FixtureType",
		"<GDTF":                                "could not be read",
	} {
		if _, err := ReadGDTF(gdtfZip(t, "description.xml", body)); err == nil || !strings.Contains(err.Error(), why) {
			t.Errorf("%q: %v", body, err)
		}
	}
	if _, err := ReadGDTF(gdtfZip(t, "other.xml", testGDTF)); err == nil || !strings.Contains(err.Error(), "no description.xml") {
		t.Errorf("no description: %v", err)
	}
	if _, err := ReadGDTF([]byte("plain text")); err == nil || !strings.Contains(err.Error(), "not a zip") {
		t.Errorf("not a zip: %v", err)
	}
}

func TestGDTFValue(t *testing.T) {
	for _, c := range []struct {
		s    string
		n    int
		want string
	}{{"255/1", 1, "255"}, {"32768/2", 2, "128 0"}, {"32768/2", 1, "128"}, {"255/1", 2, "255 255"}, {"128/1s", 1, "128"}} {
		got, ok := gdtfValue(c.s, c.n)
		s := []string{}
		for _, v := range got {
			s = append(s, strconv.Itoa(v))
		}
		if !ok || strings.Join(s, " ") != c.want {
			t.Errorf("%s over %d: %v %v, want %s", c.s, c.n, got, ok, c.want)
		}
	}
	if _, ok := gdtfValue("None", 1); ok {
		t.Error("None is not a value")
	}
}

func TestGDTFRoute(t *testing.T) {
	o, _ := testOutput(t)
	mux := http.NewServeMux()
	mountOutput(mux)
	post := func(body []byte) (int, string) {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/sacn/out/profiles/gdtf", bytes.NewReader(body)))
		b, _ := io.ReadAll(w.Body)
		return w.Code, string(b)
	}
	file := gdtfZip(t, "description.xml", testGDTF)
	code, body := post(file)
	if code != 200 || !strings.Contains(body, `"saved":["Acme Test Wash 400 Basic","Acme Test Wash 400 Cells"]`) || !strings.Contains(body, `"fixture":"Acme Test Wash 400"`) {
		t.Fatalf("%d %s", code, body)
	}
	// A second import replaces them: still two of the operator's own, and kept on disk.
	if code, _ := post(file); code != 200 || len(o.profiles) != 2 {
		t.Errorf("again: %d, %d profiles", code, len(o.profiles))
	}
	// An edit from the page (name and channels only) keeps the RDM details; fewer channels drops them.
	save := func(channels string) *ProfileRDM {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/sacn/out/profiles/save", strings.NewReader(`{"name":"Acme Test Wash 400 Basic","channels":`+channels+`}`)))
		if w.Code != 200 {
			t.Fatalf("save: %d %s", w.Code, w.Body)
		}
		return o.profile("Acme Test Wash 400 Basic").RDM
	}
	six := `[{"type":"dimmer"},{"type":"red"},{"type":"pan"},{"type":"pan","fine":true},{"type":"other"},{"type":"other"}]`
	if r := save(six); r == nil || r.ModelID != 0x41 {
		t.Errorf("an edit lost the RDM details: %+v", r)
	}
	if r := save(`[{"type":"dimmer"}]`); r != nil {
		t.Errorf("a profile with other channels kept the RDM details: %+v", r)
	}
	o.mu.Lock()
	o.profiles = nil
	o.loaded = false
	o.load()
	n := len(o.profiles)
	o.mu.Unlock()
	if n != 2 {
		t.Errorf("%d profiles read back from the file", n)
	}
	if code, body := post([]byte("nope")); code != 400 || !strings.Contains(body, "not a zip") {
		t.Errorf("bad file: %d %s", code, body)
	}
}

func TestGDTFRDM(t *testing.T) {
	g, err := ReadGDTF(gdtfZip(t, "description.xml", testGDTF))
	if err != nil {
		t.Fatal(err)
	}
	if g.RDM != "7A70:0041, personality known for 2 of 2" {
		t.Errorf("RDM = %q", g.RDM)
	}
	for _, p := range g.Profiles {
		want := map[string]int{"Basic": 1, "Cells": 2}[p.RDM.Mode]
		// Personality 3 is Cells in one software version and Basic in the other: neither gets it.
		if p.RDM.ManufacturerID != 0x7A70 || p.RDM.ModelID != 0x41 || len(p.RDM.Personalities) != 1 || p.RDM.Personalities[0] != want {
			t.Errorf("%s: RDM = %+v", p.Name, *p.RDM)
		}
	}
	// A maker ID of 0 is a file with the RDM part left empty.
	g, err = ReadGDTF(gdtfZip(t, "description.xml", strings.Replace(testGDTF, `ManufacturerID="0x7A70"`, `ManufacturerID="0x0"`, 1)))
	if err != nil {
		t.Fatal(err)
	}
	if g.RDM != "" || g.Profiles[0].RDM != nil {
		t.Errorf("maker 0: RDM = %q, %+v", g.RDM, g.Profiles[0].RDM)
	}
	for in, want := range map[string]int{"0x4F75": 0x4F75, "4f75": 0x4F75, "0X10": 16} {
		if n, ok := gdtfHex(in); !ok || n != want {
			t.Errorf("gdtfHex(%q) = %d, %v", in, n, ok)
		}
	}
	if _, ok := gdtfHex("none"); ok {
		t.Error("gdtfHex took a word")
	}
}

// A mode whose channels sit on a geometry referenced more than once has cells: where
// each copy is on the fixture, in the file's order, with its lowest channel.
func TestGDTFCells(t *testing.T) {
	g, err := ReadGDTF(gdtfZip(t, "description.xml", testGDTF))
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range g.Profiles {
		cells := len(p.Cells)
		if strings.Contains(p.Name, "Cells") {
			// Cell 1 is on the right (x +0.1), cell 2 on the left; channels 2-4 and 5-7.
			want := []ProfileCell{{N: 1, X: 1, Y: 0, Channel: 2}, {N: 2, X: 0, Y: 0, Channel: 5}}
			if cells != 2 || p.Cells[0] != want[0] || p.Cells[1] != want[1] {
				t.Errorf("%s: cells %+v, want %+v", p.Name, p.Cells, want)
			}
			if err := p.validate(); err != nil {
				t.Errorf("%s: %v", p.Name, err)
			}
		} else if cells != 0 {
			t.Errorf("%s: a fixture that is one light has cells %+v", p.Name, p.Cells)
		}
	}
	bad := Profile{Name: "x", Channels: chans("dimmer"), Cells: []ProfileCell{{N: 1}, {N: 2}}}
	if err := bad.validate(); err == nil {
		t.Error("two cells on one spot passed")
	}
}
