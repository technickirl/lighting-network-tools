package sacn

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/technickirl/lighting-network-tools/internal/luminex"
)

// capture stands in for the network: every packet the sender would send, and where to.
type capture struct {
	mu   sync.Mutex
	pkts []any
	to   []string // "ip:port"
	fail map[string]error
}

func (c *capture) write(to *net.UDPAddr, pkt []byte) error {
	p, err := Parse(pkt)
	if err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if err := c.fail[to.IP.String()]; err != nil {
		return err
	}
	c.pkts, c.to = append(c.pkts, p), append(c.to, to.String())
	return nil
}

// group is where multicast sends a universe.
func group(u uint16) string { return (&net.UDPAddr{IP: GroupAddr(u), Port: Port}).String() }

func (c *capture) data() []*Data {
	c.mu.Lock()
	defer c.mu.Unlock()
	var out []*Data
	for _, p := range c.pkts {
		if d, ok := p.(*Data); ok {
			out = append(out, d)
		}
	}
	return out
}

func TestSenderSendsThenSaysItStopped(t *testing.T) {
	s, c := NewSender(), &capture{}
	s.write = c.write
	if err := s.Set(7, map[int]byte{1: 255, 512: 9}); err != nil {
		t.Fatal(err)
	}
	if err := s.Set(7, map[int]byte{513: 1}); err == nil {
		t.Error("address 513 was accepted")
	}
	if err := s.Start("test0", 201, ""); err == nil {
		t.Error("priority 201 was accepted")
	}
	if len(c.data()) != 0 {
		t.Fatal("something was sent before Start")
	}
	if err := s.Start("test0", 90, "Tester"); err != nil {
		t.Fatal(err)
	}
	if err := s.Start("test0", 90, "Tester"); err == nil {
		t.Error("a second Start was accepted")
	}
	time.Sleep(150 * time.Millisecond)
	s.Stop()
	s.Stop() // harmless

	ds := c.data()
	if len(ds) < 6 {
		t.Fatalf("%d data packets in 150 ms", len(ds))
	}
	for i, d := range ds {
		if d.Universe != 7 || d.Priority != 90 || d.Source != "Tester" || d.CID != s.CID() || len(d.Slots) != 512 || d.Slots[0] != 255 || d.Slots[511] != 9 {
			t.Fatalf("packet %d: %+v", i, d)
		}
		if i > 0 && d.Seq != ds[i-1].Seq+1 {
			t.Errorf("packet %d: sequence %d after %d", i, d.Seq, ds[i-1].Seq)
		}
		if last3 := i >= len(ds)-3; (d.Options&OptTerminated != 0) != last3 {
			t.Errorf("packet %d of %d: options %#x", i, len(ds), d.Options)
		}
	}
	c.mu.Lock()
	disc, ok := c.pkts[0].(*Discovery)
	to := c.to[0]
	n := len(c.pkts)
	c.mu.Unlock()
	if !ok || to != group(DiscoveryUniverse) || len(disc.Universes) != 1 || disc.Universes[0] != 7 {
		t.Errorf("the first packet should announce universe 7: %+v to %s", c.pkts[0], to)
	}
	time.Sleep(60 * time.Millisecond)
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.pkts) != n {
		t.Error("packets after Stop")
	}
}

func TestSenderDryRunSendsNothing(t *testing.T) {
	luminex.DryRun = true
	defer func() { luminex.DryRun = false }()
	s, c := NewSender(), &capture{}
	s.write = c.write
	_ = s.Set(1, map[int]byte{1: 255})
	if err := s.Start("test0", 100, ""); err != nil {
		t.Fatal(err)
	}
	time.Sleep(80 * time.Millisecond)
	s.Release(1)
	s.Stop()
	if len(c.pkts) != 0 {
		t.Errorf("%d packets sent under DRY_RUN", len(c.pkts))
	}
}

func TestSenderLimits(t *testing.T) {
	s := NewSender()
	for u := 1; u <= MaxOutput; u++ {
		if err := s.Ensure(uint16(u)); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Ensure(500); err == nil {
		t.Errorf("universe %d was accepted", MaxOutput+1)
	}
	if err := s.Ensure(0); err == nil {
		t.Error("universe 0 was accepted")
	}
	s.Release(3)
	if err := s.Ensure(500); err != nil {
		t.Error(err)
	}
}

// A controller on temporary files, with no receiver socket and no network.
func testOutput(t *testing.T) (*output, *capture) {
	t.Helper()
	file := filepath.Join(t.TempDir(), "sacn.json")
	oldPath, oldOut := settingsPath, out
	settingsPath = func() string { return file }
	rx, _ := testReceiver()
	SetSharedForTests(rx)
	out = &output{sender: NewSender()}
	c := &capture{}
	out.sender.write = c.write
	t.Cleanup(func() { out.sender.Stop(); settingsPath, out = oldPath, oldOut; SetSharedForTests(nil) })
	return out, c
}

func TestPatch(t *testing.T) {
	o, _ := testOutput(t)
	o.mu.Lock()
	defer o.mu.Unlock()
	o.load()
	if err := o.add("Par 4", "rgb", 2, 10, 3); err != nil {
		t.Fatal(err)
	}
	for i, want := range []Fixture{{Name: "Par 4", Address: 10}, {Name: "Par 5", Address: 13}, {Name: "Par 6", Address: 16}} {
		if f := o.fixtures[i]; f.Name != want.Name || f.Address != want.Address || f.Universe != 2 || f.Profile != "RGB" {
			t.Errorf("fixture %d: %+v", i, f)
		}
	}
	for _, bad := range []struct {
		profile           string
		universe, addr, n int
		why               string
	}{
		{"RGB", 2, 18, 1, "is already patched"},
		{"RGB", 2, 511, 1, "past 512"},
		{"RGB", 2, 1, 4, "is already patched"},
		{"Nope", 2, 100, 1, "no profile"},
		{"RGB", 0, 1, 1, "universes run"},
		{"RGB", 2, 0, 1, "addresses run"},
	} {
		if err := o.add("x", bad.profile, bad.universe, bad.addr, bad.n); err == nil || !strings.Contains(err.Error(), bad.why) {
			t.Errorf("%+v: %v", bad, err)
		}
	}
	if err := o.add("Wash", "Dimmer", 2, 1, 2); err != nil {
		t.Fatal(err)
	}
	if o.fixtures[0].Name != "Wash 1" || o.fixtures[1].Name != "Wash 2" || o.fixtures[2].Name != "Par 4" {
		t.Errorf("order and names: %+v", o.fixtures)
	}

	// A profile with a default: patched at it, back to it on Clear, zero when removed.
	o.profiles = append(o.profiles, Profile{Name: "Mover", Channels: []Channel{{Name: "Dim", Type: "dimmer"}, {Name: "Mode", Type: "other", Default: 128}}})
	if err := o.add("M", "Mover", 5, 101, 1); err != nil {
		t.Fatal(err)
	}
	_ = o.sender.Set(5, map[int]byte{101: 200, 102: 3, 300: 77})
	o.clear()
	if l, _ := o.sender.Levels(5); l[100] != 0 || l[101] != 128 || l[299] != 0 {
		t.Errorf("after Clear: %v %v %v", l[100], l[101], l[299])
	}
	var id int
	for _, f := range o.fixtures {
		if f.Name == "M" {
			id = f.ID
		}
	}
	o.remove([]int{id})
	if _, carried := o.sender.Levels(5); carried {
		t.Error("universe 5 is still in the output with nothing on it")
	}
	if _, carried := o.sender.Levels(2); !carried {
		t.Error("universe 2 was dropped though fixtures are patched there")
	}

	// The patch comes back on the next run, at the profiles' defaults.
	again := &output{sender: NewSender()}
	again.load()
	if len(again.fixtures) != 5 || again.fixtures[2].Name != "Par 4" {
		t.Errorf("reloaded patch: %+v", again.fixtures)
	}
}

// A universe can be carried without being sent, and one with nothing on it can
// be ticked to send zeros.
func TestUniverseSendTicks(t *testing.T) {
	o, c := testOutput(t)
	o.mu.Lock()
	o.load()
	if err := o.add("Par 1", "rgb", 1, 1, 1); err != nil {
		t.Fatal(err)
	}
	if err := o.add("Par 2", "rgb", 2, 1, 1); err != nil {
		t.Fatal(err)
	}
	if err := o.setSend(2, false); err != nil { // patched, but not sent
		t.Fatal(err)
	}
	if err := o.setSend(9, true); err != nil { // nothing on it: zeros
		t.Fatal(err)
	}
	if err := o.setSend(0, false); err != nil {
		t.Fatal(err)
	}
	if err := o.setSend(1, true); err != nil {
		t.Fatal(err)
	}
	if err := o.setSend(9, true); err != nil {
		t.Fatal(err)
	}
	if err := o.setSend(70000, true); err == nil {
		t.Error("universe 70000 was accepted")
	}
	o.clear() // an empty universe that was ticked is kept
	o.mu.Unlock()
	if us := o.sender.Universes(); len(us) != 3 || us[2] != 9 {
		t.Fatalf("carried %v, want 1 2 9", us)
	}
	sentTo := func() map[uint16]int {
		n := map[uint16]int{}
		for _, d := range c.data() {
			if d.Options&OptTerminated == 0 {
				n[d.Universe]++
			}
		}
		return n
	}
	if err := o.sender.Start("test0", 100, ""); err != nil {
		t.Fatal(err)
	}
	time.Sleep(120 * time.Millisecond)
	if n := sentTo(); n[1] == 0 || n[9] == 0 || n[2] != 0 {
		t.Fatalf("sent %v, want universes 1 and 9 only", n)
	}
	for _, u := range o.state().Universes {
		if want := u.Universe != 2; u.Sending != want {
			t.Errorf("universe %d: sending %v", u.Universe, u.Sending)
		}
	}
	// Unticking while it runs says so to receivers, then nothing more goes out.
	o.mu.Lock()
	_ = o.setSend(1, false)
	_ = o.setSend(2, true)
	o.mu.Unlock()
	stopped := 0
	for _, d := range c.data() {
		if d.Universe == 1 && d.Options&OptTerminated != 0 {
			stopped++
		}
	}
	if stopped != 3 {
		t.Errorf("%d stream-terminated packets on universe 1, want 3", stopped)
	}
	before := sentTo()
	time.Sleep(120 * time.Millisecond)
	if after := sentTo(); after[1] != before[1] || after[2] == 0 {
		t.Errorf("after unticking 1 and ticking 2: %v then %v", before, after)
	}
	o.sender.Stop()

	// What was ticked is remembered by the next run.
	next := &output{sender: NewSender()}
	next.mu.Lock()
	next.load()
	next.mu.Unlock()
	for u, want := range map[uint16]bool{1: false, 2: true, 9: true} {
		if got := next.sender.Sending(u); got != want {
			t.Errorf("after a restart universe %d: sending %v, want %v", u, got, want)
		}
	}
}

func TestOutputRoutes(t *testing.T) {
	_, c := testOutput(t)
	mux := http.NewServeMux()
	Mount(mux)
	call := func(path, body string) (int, string) {
		method := "POST"
		if body == "" {
			method = "GET"
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(method, path, strings.NewReader(body)))
		return w.Code, w.Body.String()
	}
	for _, s := range []struct {
		path, body string
		code       int
		want       string
	}{
		{"/api/sacn/out", "", 200, `"running":false`},
		{"/api/sacn/out", "", 200, `"name":"Dimmer + RGBW"`},
		{"/api/sacn/out/start", `{"interface":"test0","priority":100}`, 400, "nothing to send yet"},
		{"/api/sacn/out/profiles/save", `{"name":"rgb","channels":[{"name":"R","type":"red"}]}`, 400, "built-in profile"},
		{"/api/sacn/out/profiles/save", `{"name":"Mine","channels":[{"name":"R","type":"pink"}]}`, 400, "not a channel type"},
		{"/api/sacn/out/profiles/save", `{"name":"Mine","channels":[]}`, 400, "1 to 512 channels"},
		{"/api/sacn/out/profiles/save", `{"name":" Mine ","channels":[{"name":"","type":"dimmer","default":255},{"name":"<b>","type":"red"}]}`, 200, `"name":"Mine","channels":[{"name":"Ch 1","type":"dimmer","default":255,"highlight":128}`},
		{"/api/sacn/out/fixtures/add", `{"name":"A","profile":"Mine","universe":3,"address":511}`, 200, `"universe":3,"address":511`},
		{"/api/sacn/out/profiles/save", `{"name":"mine","channels":[{"name":"D","type":"dimmer"},{"name":"R","type":"red"},{"name":"G","type":"green"}]}`, 400, "would run to 513, past 512"},
		{"/api/sacn/out/profiles/save", `{"name":"Two","channels":[{"name":"D","type":"dimmer"},{"name":"R","type":"red"}]}`, 200, `"name":"Two"`},
		{"/api/sacn/out/fixtures/add", `{"name":"B 1","profile":"Two","universe":4,"address":1,"count":2}`, 200, `"name":"B 2","profile":"Two","universe":4,"address":3`},
		{"/api/sacn/out/profiles/save", `{"name":"Two","channels":[{"name":"D","type":"dimmer"},{"name":"R","type":"red"},{"name":"G","type":"green"}]}`, 400, `would overlap \"B 2\"`},
		{"/api/sacn/out/profiles/save", `{"name":"Two","channels":[{"name":"Dim","type":"dimmer"},{"name":"Red","type":"red"}]}`, 200, `{"name":"Dim","type":"dimmer"`},
		{"/api/sacn/out/profiles/save", `{"name":"Two","channels":[{"name":"Dim","type":"dimmer"}]}`, 400, "before changing its channel count"},
		{"/api/sacn/out/profiles/save", `{"name":"Bad","channels":[{"name":"D","type":"dimmer","highlight":300}]}`, 400, "highlight level runs from 0 to 255"},
		{"/api/sacn/out/profiles/delete", `{"name":"mine"}`, 400, "uses this profile"},
		{"/api/sacn/out/levels", `{"universe":3,"set":[[512,256]]}`, 400, "levels run from 0 to 255"},
		{"/api/sacn/out/levels", `{"universe":3,"set":[[0,1]]}`, 400, "addresses run from 1 to 512"},
		{"/api/sacn/out/levels", `{"universe":3,"set":[[512,7]]}`, 200, `"ok":true`},
		{"/api/sacn/out/release", `{"universe":3}`, 400, "fixtures patched"},
		{"/api/sacn/out/start", `{"interface":"test0","priority":300}`, 400, "priority runs from 0 to 200"},
		{"/api/sacn/out/start", `{"interface":"test0","priority":120,"name":"Bench"}`, 200, `"running":true,"priority":120,"name":"Bench","interface":"test0"`},
		{"/api/sacn/out/start", `{"interface":"test0","priority":120}`, 400, "already sending"},
	} {
		code, body := call(s.path, s.body)
		if code != s.code || !strings.Contains(body, s.want) {
			t.Errorf("%s %s: %d, want %d with %q in\n%s", s.path, s.body, code, s.code, s.want, body)
		}
	}
	time.Sleep(80 * time.Millisecond)
	ds := c.data()
	if len(ds) == 0 || ds[0].Universe != 3 || ds[0].Priority != 120 || ds[0].Slots[510] != 255 || ds[0].Slots[511] != 7 {
		t.Fatalf("on the wire: %d packets, first %+v", len(ds), ds)
	}
	if code, body := call("/api/sacn/out/stop", "{}"); code != 200 || !strings.Contains(body, `"running":false`) {
		t.Errorf("stop: %d %s", code, body)
	}
	for _, s := range []struct{ body, want string }{
		{`{"id":99,"on":true}`, "no longer patched"},
		{`{"id":1,"on":true}`, `"highlight":true,"canHighlight":true`},
		{`{"id":1,"on":false}`, `"highlight":false,"canHighlight":true`},
	} {
		if _, body := call("/api/sacn/out/fixtures/highlight", s.body); !strings.Contains(body, s.want) {
			t.Errorf("highlight %s: want %q in\n%s", s.body, s.want, body)
		}
	}
	// The settings last started with are offered again; the list of universes to listen to is kept.
	var s settings
	b, _ := json.Marshal(loadSettings())
	_ = json.Unmarshal(b, &s)
	if s.Interface != "test0" || s.Priority == nil || *s.Priority != 120 || s.Name != "Bench" {
		t.Errorf("saved settings: %s", b)
	}
}

// The real sockets, only when asked for: SACN_LIVE_IFACE=en0 go test -run LiveLoopback ./internal/sacn
// It multicasts universe 63999 at priority 0, all zeros, from that interface for
// up to three seconds and expects this computer's own receiver to hear it. That
// does go onto the network, so it is never run by default.
func TestLiveLoopback(t *testing.T) {
	iface := os.Getenv("SACN_LIVE_IFACE")
	if iface == "" {
		t.Skip("set SACN_LIVE_IFACE to an interface name to run it")
	}
	rx, err := Open(Port)
	if err != nil {
		t.Fatal(err)
	}
	defer rx.Close()
	rx.SetWatch([]uint16{63999})
	s := NewSender()
	if err := s.Ensure(63999); err != nil {
		t.Fatal(err)
	}
	if err := s.Start(iface, 0, "loopback test"); err != nil {
		t.Fatal(err)
	}
	defer s.Stop()
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
		for _, src := range rx.Universe(63999).Sources {
			if src.CID == s.CID().String() && src.Live {
				t.Logf("heard from %s at %.0f Hz", src.IP, src.FPS)
				return
			}
		}
	}
	t.Fatalf("nothing heard on universe 63999 from %s: %s", iface, s.State().Error)
}

func TestHighlightFadesInAndBack(t *testing.T) {
	old := HighlightFade
	HighlightFade = 60 * time.Millisecond
	defer func() { HighlightFade = old }()
	o, _ := testOutput(t)
	level := func(a int) byte { l, _ := o.sender.Levels(1); return l[a-1] }
	leave := -1
	o.mu.Lock()
	o.load()
	o.profiles = append(o.profiles, Profile{Name: "Plain", Channels: []Channel{{Name: "Ch 1", Type: "other", Highlight: &leave}}})
	if err := o.add("Par 1", "Dimmer + RGBW", 1, 1, 2); err != nil {
		t.Fatal(err)
	}
	if err := o.add("X", "Plain", 1, 100, 1); err != nil {
		t.Fatal(err)
	}
	_ = o.sender.Set(1, map[int]byte{1: 10, 2: 40, 5: 99})
	par, plain := o.fixtures[0].ID, o.fixtures[2].ID
	if err := o.highlight(plain, true); err == nil || !strings.Contains(err.Error(), "no highlight levels") {
		t.Errorf("a profile with no highlight levels: %v", err)
	}
	if err := o.highlight(par, true); err != nil {
		t.Fatal(err)
	}
	if level(1) != 10 {
		t.Error("the level jumped: it should fade")
	}
	o.mu.Unlock()

	time.Sleep(25 * time.Millisecond)
	if mid := level(1); mid <= 10 || mid >= 128 {
		t.Errorf("part way through the fade the dimmer is at %d", mid)
	}
	time.Sleep(120 * time.Millisecond)
	// Dimmer at 50%, red, green and blue at full, white where it was, the next fixture untouched.
	if got := []byte{level(1), level(2), level(3), level(4), level(5), level(6)}; string(got) != string([]byte{128, 255, 255, 255, 99, 0}) {
		t.Errorf("highlighted: %v", got)
	}
	if st := o.state(); !st.Fixtures[0].Highlight || st.Fixtures[1].Highlight || st.Fixtures[2].CanHighlight {
		t.Errorf("state: %+v", st.Fixtures)
	}

	o.mu.Lock()
	_ = o.highlight(par, true) // again: nothing new, and the levels to go back to are kept
	_ = o.highlight(par, false)
	o.mu.Unlock()
	time.Sleep(150 * time.Millisecond)
	if got := []byte{level(1), level(2), level(3), level(4), level(5)}; string(got) != string([]byte{10, 40, 0, 0, 99}) {
		t.Errorf("after highlight: %v", got)
	}

	// Clear in the middle of a fade stops it and forgets the highlight.
	o.mu.Lock()
	_ = o.highlight(par, true)
	o.clear()
	o.mu.Unlock()
	time.Sleep(150 * time.Millisecond)
	if st := o.state(); level(1) != 0 || level(2) != 0 || st.Fixtures[0].Highlight {
		t.Errorf("after Clear: %d %d %+v", level(1), level(2), st.Fixtures[0])
	}
}

func TestFineChannels(t *testing.T) {
	hl := func(v int) *int { return &v }
	p := Profile{Name: "Mover", Channels: []Channel{
		{Name: "Dimmer", Type: "dimmer"}, {Name: "Dimmer fine", Type: "other", Fine: true},
		{Name: "Pan", Type: "pan", Default: 128}, {Name: "Pan fine", Type: "pan", Fine: true, Highlight: hl(77)},
		{Name: "Red", Type: "red"}, {Name: "Red fine", Fine: true},
	}}
	if err := p.validate(); err != nil {
		t.Fatal(err)
	}
	// A fine channel takes its coarse one's type, and its highlight follows: exact
	// on the coarse half (128 and 0), both halves at full, and alone when the coarse one is.
	for i, want := range []struct {
		typ string
		hl  int
	}{{"dimmer", 128}, {"dimmer", 0}, {"pan", -1}, {"pan", -1}, {"red", 255}, {"red", 255}} {
		if c := p.Channels[i]; c.Type != want.typ || *c.Highlight != want.hl {
			t.Errorf("channel %d: type %s highlight %d, want %s %d", i+1, c.Type, *c.Highlight, want.typ, want.hl)
		}
	}
	for _, bad := range [][]Channel{
		{{Name: "A", Type: "dimmer", Fine: true}},
		{{Name: "A", Type: "dimmer"}, {Name: "B", Fine: true}, {Name: "C", Fine: true}},
	} {
		if err := (&Profile{Name: "Bad", Channels: bad}).validate(); err == nil {
			t.Errorf("%+v: saved, want an error", bad)
		}
	}
}

// Highlight on, off, and on again before the fade back has finished: the fixture must still end where it began,
// not at the half-faded levels the second "on" found on the wire.
func TestHighlightAgainWhileFadingBack(t *testing.T) {
	old := HighlightFade
	HighlightFade = 60 * time.Millisecond
	defer func() { HighlightFade = old }()
	o, _ := testOutput(t)
	level := func(a int) byte { l, _ := o.sender.Levels(1); return l[a-1] }
	o.mu.Lock()
	o.load()
	if err := o.add("Par 1", "Dimmer + RGBW", 1, 1, 1); err != nil {
		t.Fatal(err)
	}
	_ = o.sender.Set(1, map[int]byte{1: 10, 2: 40})
	par := o.fixtures[0].ID
	_ = o.highlight(par, true)
	o.mu.Unlock()
	time.Sleep(120 * time.Millisecond) // fully highlighted

	o.mu.Lock()
	_ = o.highlight(par, false)
	o.mu.Unlock()
	time.Sleep(25 * time.Millisecond) // part way back
	if mid := level(1); mid <= 10 || mid >= 128 {
		t.Fatalf("not part way back: dimmer at %d", mid)
	}
	o.mu.Lock()
	_ = o.highlight(par, true)
	o.mu.Unlock()
	time.Sleep(120 * time.Millisecond)
	o.mu.Lock()
	_ = o.highlight(par, false)
	o.mu.Unlock()
	time.Sleep(150 * time.Millisecond)
	if got := []byte{level(1), level(2)}; got[0] != 10 || got[1] != 40 {
		t.Errorf("after the second highlight the fixture is at %v, wanted [10 40]", got)
	}
	o.mu.Lock()
	left := len(o.restoring)
	o.mu.Unlock()
	if left != 0 {
		t.Errorf("%d fixtures still marked as fading back", left)
	}
}

// Clear must never put a frame on the wire with a fixture's defaults at zero: a mover would twitch to pan 0.
func TestClearNeverShowsDefaultsAtZero(t *testing.T) {
	o, _ := testOutput(t)
	o.mu.Lock()
	o.load()
	o.profiles = append(o.profiles, Profile{Name: "Mover", Channels: []Channel{{Name: "Pan", Type: "other", Default: 128}}})
	if err := o.add("M", "Mover", 1, 1, 1); err != nil {
		t.Fatal(err)
	}
	o.mu.Unlock()
	stop, sawZero := make(chan struct{}), make(chan bool, 1)
	go func() {
		for {
			select {
			case <-stop:
				sawZero <- false
				return
			default:
				if l, ok := o.sender.Levels(1); ok && l[0] == 0 {
					sawZero <- true
					return
				}
			}
		}
	}()
	for i := 0; i < 2000; i++ {
		o.mu.Lock()
		o.clear()
		o.mu.Unlock()
	}
	close(stop)
	if <-sawZero {
		t.Error("pan was at 0 part way through a Clear")
	}
}

// Start and Stop pressed together (two pages) must leave the sender either running and sending, or stopped.
func TestStartAndStopTogether(t *testing.T) {
	o, c := testOutput(t)
	s := o.sender
	_ = s.Set(1, map[int]byte{1: 255})
	var wg sync.WaitGroup
	for i := 0; i < 40; i++ {
		wg.Add(2)
		go func() { defer wg.Done(); _ = s.Start("test0", 100, "") }()
		go func() { defer wg.Done(); s.Stop() }()
	}
	wg.Wait()
	s.Stop()
	if s.State().Running {
		t.Fatal("still running after Stop")
	}
	before := len(c.data())
	if err := s.Start("test0", 100, ""); err != nil {
		t.Fatal(err)
	}
	time.Sleep(120 * time.Millisecond)
	if !s.State().Running || len(c.data()) == before {
		t.Errorf("running %v, %d packets since Start", s.State().Running, len(c.data())-before)
	}
}

// A console already sending a universe stops this tool from starting on it, from
// ticking it and from adding it while running, unless the request says to send over
// other sources. A source at a higher priority is not in the way.
func TestOtherSourceInTheWay(t *testing.T) {
	_, c := testOutput(t)
	rx, _ := Shared()
	mux := http.NewServeMux()
	Mount(mux)
	call := func(path, body string) (int, string) {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/sacn/out/"+path, strings.NewReader(body)))
		return w.Code, w.Body.String()
	}
	expect := func(path, body string, code int, want string) {
		t.Helper()
		if got, ans := call(path, body); got != code || !strings.Contains(ans, want) {
			t.Errorf("%s %s: %d, want %d with %q in\n%s", path, body, got, code, want, ans)
		}
	}
	seq := uint8(0)
	desk := func(u uint16, priority uint8) {
		seq++
		rx.handle(Data{CID: cid(7), Source: "Desk", Priority: priority, Seq: seq, Universe: u, Slots: []byte{255}}.Marshal(), net.IPv4(10, 0, 0, 9))
	}
	expect("fixtures/add", `{"name":"A","profile":"rgb","universe":1,"address":1}`, 200, `"universe":1`)
	expect("send", `{"universe":2,"on":true}`, 200, `"universe":2`)
	expect("send", `{"universe":2,"on":false}`, 200, `"universe":2`)
	desk(1, 100)
	desk(2, 100)

	// The page is told who is there, and Start is refused at the same or a higher priority.
	expect("send", `{"universe":1,"on":true}`, 200, `"others":[{"name":"Desk","ip":"10.0.0.9","priority":100}]`)
	expect("start", `{"interface":"test0","priority":100}`, 400, "Desk (10.0.0.9, priority 100) is sending universe 1")
	expect("start", `{"interface":"test0","priority":150}`, 400, "Nothing was sent")
	if len(c.data()) != 0 {
		t.Fatalf("sent %d packets though refused", len(c.data()))
	}
	// Below the desk's priority nodes ignore this tool, so it may start.
	expect("start", `{"interface":"test0","priority":90}`, 200, `"running":true`)
	// Running: universe 2 (unticked) and a new universe 3 stay out while the desk is on them at a lower priority.
	desk(2, 50)
	desk(3, 50)
	expect("send", `{"universe":2,"on":true}`, 400, "is sending universe 2")
	expect("send", `{"universe":0,"on":true}`, 400, "is sending universe 2")
	expect("levels", `{"universe":3,"set":[[1,255]]}`, 400, "is sending universe 3")
	expect("fixtures/add", `{"name":"B","profile":"rgb","universe":3,"address":1}`, 400, "is sending universe 3")
	if _, carried := out.sender.Levels(3); carried || out.sender.Sending(2) {
		t.Fatal("a refused universe is in the output")
	}
	// A universe already being sent is not asked about again.
	expect("levels", `{"universe":1,"set":[[1,255]]}`, 200, `"ok":true`)
	// Said out loud, it goes.
	expect("send", `{"universe":2,"on":true,"overOthers":true}`, 200, `"sending":true`)
	expect("levels", `{"universe":3,"set":[[1,255]],"overOthers":true}`, 200, `"ok":true`)
	expect("stop", `{}`, 200, `"running":false`)
	expect("start", `{"interface":"test0","priority":100}`, 400, "is sending universe")
	expect("start", `{"interface":"test0","priority":100,"overOthers":true}`, 200, `"running":true`)
}

func TestInTheWay(t *testing.T) {
	heard := map[int][]otherSource{
		4: {{Name: "High", IP: "10.0.0.1", Priority: 150}},
		5: {{Name: "", IP: "10.0.0.2", Priority: 100}},
		6: {{Name: "Per channel", IP: "10.0.0.3", Priority: 200, PerAddress: true}},
	}
	for _, c := range []struct {
		us       []uint16
		priority int
		want     string
	}{
		{[]uint16{1, 4}, 100, ""},
		{[]uint16{4}, 150, "High (10.0.0.1, priority 150) is sending universe 4"},
		{[]uint16{5}, 99, ""},
		{[]uint16{5}, 100, "another source (10.0.0.2, priority 100) is sending universe 5"},
		{[]uint16{6}, 100, "Per channel"}, // its one priority does not say who wins
	} {
		if got := inTheWay(heard, c.us, c.priority); (c.want == "") != (got == "") || !strings.Contains(got, c.want) {
			t.Errorf("%v at %d: %q, want %q", c.us, c.priority, got, c.want)
		}
	}
}

// A patch can outlive its profile (a lost file); saving the profile again repairs it.
func TestMissingProfileCanBeSavedAgain(t *testing.T) {
	o, _ := testOutput(t)
	o.load()
	p := Profile{Name: "Wash", Channels: []Channel{{Name: "D", Type: "dimmer"}, {Name: "R", Type: "red"}}}
	o.profiles = append(o.profiles, p)
	if err := o.add("W 1", "Wash", 1, 1, 1); err != nil {
		t.Fatal(err)
	}
	o.profiles = nil
	if err := o.refits(p); err != nil {
		t.Errorf("saving the lost profile again: %v", err)
	}
	o.profiles = append(o.profiles, p)
	p.Channels = p.Channels[:1]
	if err := o.refits(p); err == nil {
		t.Error("a profile in use changed its channel count")
	}
}

func TestOperatorStatus(t *testing.T) {
	o, _ := testOutput(t)
	mux := http.NewServeMux()
	mountOutput(mux)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("GET", "/api/sacn/out/status", nil))
	if o.loaded || w.Code != 200 || !strings.Contains(w.Body.String(), `"running":false`) {
		t.Fatal(w.Body.String())
	}
	o.load()
	if err := o.addWithIdentity("Desk", "Dimmer", 1, 1, 1, "fixture-A"); err != nil {
		t.Fatal(err)
	}
	o.loaded = false
	o.fixtures = nil
	o.load()
	if len(o.fixtures) != 1 || o.fixtures[0].RDMKey != "fixture-A" {
		t.Fatal(o.fixtures)
	}
	o.recordSave("patch", os.ErrPermission)
	if len(o.state().Unsaved) != 1 {
		t.Fatal("missing save warning")
	}
	o.save("patch")
	if len(o.state().Unsaved) != 0 {
		t.Fatal("warning after successful save")
	}
}
