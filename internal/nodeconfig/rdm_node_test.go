package nodeconfig

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/technickirl/lighting-network-tools/internal/artnet"
	"github.com/technickirl/lighting-network-tools/internal/luminex"
)

// newArtNode is another maker's made-up Art-Net node on 127.0.0.1: two replies,
// ports 1 and 2 both sending to Art-Net 1 (a fixture on each line), port 3 an
// input, port 4 at 2 with RDM off and port 5 at 3 (one fixture).
func newArtNode(t *testing.T) (*artnet.FakeNode, *httptest.Server) {
	t.Helper()
	fx := func(uid artnet.UID, label string, start uint16) *artnet.FakeFixture {
		return &artnet.FakeFixture{UID: uid, Manufacturer: "Maker", Model: "Wash", ModelID: 0x0101, Category: 0x0101, Label: label,
			Software: "1.0", Start: start, Personality: 1, Personalities: []artnet.FakePersonality{{Footprint: 8, Name: "8 ch"}}}
	}
	a, b, c := fx(0x12340000000A, "Wash A", 1), fx(0x12340000000B, "Wash B", 1), fx(0x12340000000C, "Wash C", 9)
	on := map[artnet.PortAddress]bool{1: true, 3: true}
	fake, err := artnet.ServeFake("127.0.0.1:0", map[artnet.PortAddress][]*artnet.FakeFixture{1: {a}, 3: {b}},
		func(pa artnet.PortAddress) bool { return on[pa] })
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { fake.Close() })
	fake.SharedPorts = map[artnet.PortAddress][][]*artnet.FakeFixture{1: {{c}}}
	out := func(pa artnet.PortAddress) artnet.PollPort {
		return artnet.PollPort{Output: true, Address: pa, Sending: true}
	}
	off := out(2)
	off.RDMOff = true
	fake.Poll = []artnet.PollReply{
		{IP: net.IPv4(10, 9, 9, 9), ShortName: "Another node", RDM: true, Ports: []artnet.PollPort{out(7)}}, // not this node's: left out
		{BindIndex: 2, ShortName: "Rack 1", ESTA: 0x656C, RDM: true, Ports: []artnet.PollPort{off, out(3)}},
		{BindIndex: 1, ShortName: "Rack 1", LongName: "Rack 1 node", ESTA: 0x656C, RDM: true, Firmware: 0x0203, MAC: "02:00:00:00:01:01",
			Report: "#0001 [5] OK", Ports: []artnet.PollPort{out(1), out(1), {Input: true, Address: 9}}},
	}

	ctl, err := artnet.Open("127.0.0.1:0", fake.Addr().Port)
	if err != nil {
		t.Fatal(err)
	}
	ctl.Timeout = 300 * time.Millisecond
	t.Cleanup(func() { ctl.Close() })
	old := rdmController
	rdmController = func() (*artnet.Controller, error) { return ctl, nil }
	t.Cleanup(func() { rdmController = old })

	mux := http.NewServeMux()
	Mount(mux, Options{})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	reset := func() {
		rdmStore.Lock()
		rdmStore.m = map[string]*rdmNodeState{}
		rdmStore.Unlock()
		artNodes.Lock()
		artNodes.m = map[string]*artNode{}
		artNodes.Unlock()
	}
	reset()
	t.Cleanup(reset)
	return fake, srv
}

func artCall(t *testing.T, srv *httptest.Server, method, path, body string) (int, obj) {
	t.Helper()
	req, _ := http.NewRequest(method, srv.URL+"/api/artnode/127.0.0.1"+path, strings.NewReader(body))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var out obj
	_ = json.NewDecoder(res.Body).Decode(&out)
	return res.StatusCode, out
}

func TestArtNodeRDMPorts(t *testing.T) {
	_, srv := newArtNode(t)
	code, out := artCall(t, srv, "GET", "/rdm", "")
	if code != 200 {
		t.Fatalf("%d %v", code, out)
	}
	var got []string
	for _, p := range out["ports"].([]any) {
		m := p.(map[string]any)
		got = append(got, strings.Join([]string{m["name"].(string), m["source"].(string), jsonText(m["rdm"]), jsonText(m["count"])}, " | "))
	}
	want := []string{
		"Ports 1 and 2 | Art-Net 0:0:1 (1) | true | 2", // both lines' tables
		"Port 4 | Art-Net 0:0:2 (2) | false | -1",
		"Port 5 | Art-Net 0:0:3 (3) | true | 1",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("ports\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	node := out["node"].(map[string]any)
	if node["maker"] != "ELC" || node["longName"] != "Rack 1 node" || node["firmware"] != "2.3" || node["mac"] != "02:00:00:00:01:01" {
		t.Errorf("node %v", node)
	}
	// Kept apart from a LumiNode's tab at the same address.
	if s := rdmSnapshot("127.0.0.1"); len(s.Ports) != 0 {
		t.Errorf("LumiNode state at the same address: %+v", s.Ports)
	}
	if s := rdmSnapshot("artnet:127.0.0.1"); len(s.Ports) != 3 {
		t.Errorf("Art-Net node state: %+v", s.Ports)
	}
}

func TestArtNodeRDMReadAndEdit(t *testing.T) {
	fake, srv := newArtNode(t)
	code, out := artCall(t, srv, "GET", "/rdm/1/fixtures", "")
	if code != 200 || out["source"] != "artnet" || out["universe"] != float64(1) {
		t.Fatalf("%d %v", code, out)
	}
	var uids []string
	for _, f := range out["fixtures"].([]any) {
		uids = append(uids, f.(map[string]any)["uid"].(string))
	}
	if strings.Join(uids, " ") != "1234:0000000A 1234:0000000C" {
		t.Errorf("fixtures at Art-Net 1, both lines: %v", uids)
	}
	if code, out = artCall(t, srv, "GET", "/rdm/4/fixtures", ""); code != 502 || !strings.Contains(out["error"].(string), "RDM is off on port 4") {
		t.Errorf("port with RDM off: %d %v", code, out)
	}
	if code, out = artCall(t, srv, "GET", "/rdm/2/fixtures", ""); code != 502 || !strings.Contains(out["error"].(string), "no DMX output at port 2") {
		t.Errorf("a port that is part of another row: %d %v", code, out)
	}
	if code, out = artCall(t, srv, "PUT", "/rdm/1", `{"on":false}`); code != 400 || !strings.Contains(out["error"].(string), "at the node itself") {
		t.Errorf("RDM on/off: %d %v", code, out)
	}

	code, out = artCall(t, srv, "POST", "/rdm/5/fixture/1234:0000000B", `{"label":"Wash B2","start":17}`)
	if code != 200 {
		t.Fatalf("edit: %d %v", code, out)
	}
	if f := out["fixture"].(map[string]any); f["label"] != "Wash B2" || f["start"] != float64(17) {
		t.Errorf("read back %v", f)
	}
	if code, out = artCall(t, srv, "GET", "/rdm/5/fixture/1234:0000000B/details", ""); code != 200 {
		t.Errorf("details: %d %v", code, out)
	}
	if code, out = artCall(t, srv, "GET", "/rdm/1/found", ""); code != 200 || out["count"] != float64(2) {
		t.Errorf("found: %d %v", code, out)
	}
	if code, _ = artCall(t, srv, "POST", "/rdm/5/discovery", ""); code != 200 {
		t.Errorf("discovery: %d", code)
	}
	deadline := time.Now().Add(time.Second)
	for {
		fake.Lock()
		n := fake.Flushes
		fake.Unlock()
		if n == 1 || time.Now().After(deadline) {
			if n != 1 {
				t.Errorf("flushes %d, want 1", n)
			}
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// Under DRY_RUN a SET and a flush are logged, not sent; reads still go out.
func TestArtNodeRDMDryRun(t *testing.T) {
	fake, srv := newArtNode(t)
	luminex.DryRun = true
	t.Cleanup(func() { luminex.DryRun = false })
	if code, out := artCall(t, srv, "POST", "/rdm/5/discovery", ""); code != 200 {
		t.Errorf("discovery: %d %v", code, out)
	}
	code, out := artCall(t, srv, "POST", "/rdm/5/fixture/1234:0000000B", `{"label":"changed"}`)
	if code != 200 || out["dryRun"] != true {
		t.Fatalf("edit: %d %v", code, out)
	}
	fake.Lock()
	defer fake.Unlock()
	if fake.Flushes != 0 || fake.Ports[3][0].Label != "Wash B" {
		t.Errorf("sent under DRY_RUN: flushes %d label %q", fake.Flushes, fake.Ports[3][0].Label)
	}
}

func jsonText(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// A port whose universe has changed loses the fixtures read at the old one.
func TestStorePortsDropsReadAtAnotherUniverse(t *testing.T) {
	reset := func() { rdmStore.Lock(); rdmStore.m = map[string]*rdmNodeState{}; rdmStore.Unlock() }
	reset()
	t.Cleanup(reset)
	key := "artnet:10.0.0.1"
	rdmStorePorts(key, []rdmPort{{Port: 1, RDM: true, Universe: 30}, {Port: 4, RDM: true, Universe: 32}})
	rdmStoreRead(key, &rdmRead{Port: 1, Universe: 30, Fixtures: []rdmFixture{{UID: "7FF1:00000001"}}})
	rdmStoreRead(key, &rdmRead{Port: 4, Universe: 32, Fixtures: []rdmFixture{{UID: "7FF1:00000020"}}})
	rdmStorePorts(key, []rdmPort{{Port: 1, RDM: true, Universe: 17}, {Port: 4, RDM: true, Universe: 32}})
	s := rdmSnapshot(key)
	if s.Read[1] != nil || s.Read[4] == nil {
		t.Errorf("reads after port 1 moved to 17: port 1 %v, port 4 %v", s.Read[1], s.Read[4])
	}
}
