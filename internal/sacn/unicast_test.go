package sacn

import (
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// Every packet that went out, by kind, universe and destination.
type sent struct {
	data, terminated map[string]int // "universe@ip:port"
	discovery        map[string]int // "ip:port"
}

func (c *capture) sent() sent {
	c.mu.Lock()
	defer c.mu.Unlock()
	s := sent{data: map[string]int{}, terminated: map[string]int{}, discovery: map[string]int{}}
	for i, p := range c.pkts {
		switch p := p.(type) {
		case *Data:
			key := fmt.Sprintf("%d@%s", p.Universe, c.to[i])
			if p.Options&OptTerminated != 0 {
				s.terminated[key]++
			} else {
				s.data[key]++
			}
		case *Discovery:
			s.discovery[c.to[i]]++
		}
	}
	return s
}

func node(ip string) string { return ip + ":5568" }

func TestUnicastSendsEveryPacketToEveryNode(t *testing.T) {
	s, c := NewSender(), &capture{}
	s.write = c.write
	_ = s.Set(1, map[int]byte{1: 255})
	_ = s.Set(9, map[int]byte{2: 128})
	nodes := []string{"10.0.0.5", "10.0.0.6"}
	if err := s.StartUnicast([]string{"10.0.0.5", "10.0.0.6", "10.0.0.5"}, 100, "Tester"); err != nil {
		t.Fatal(err)
	}
	st := s.State()
	if st.SendTo != SendUnicast || strings.Join(st.Destinations, " ") != "10.0.0.5 10.0.0.6" || st.Interface != "" {
		t.Errorf("state while sending: %+v", st)
	}
	time.Sleep(150 * time.Millisecond)
	s.Release(9) // tells both nodes universe 9 stopped
	time.Sleep(60 * time.Millisecond)
	s.Stop() // and universe 1

	got := c.sent()
	for _, ip := range nodes {
		for _, u := range []uint16{1, 9} {
			key := fmt.Sprintf("%d@%s", u, node(ip))
			if got.data[key] < 4 {
				t.Errorf("universe %d to %s: %d data packets", u, ip, got.data[key])
			}
			if got.terminated[key] != 3 {
				t.Errorf("universe %d to %s: %d stream-terminated packets, want 3", u, ip, got.terminated[key])
			}
		}
		if got.discovery[node(ip)] != 1 {
			t.Errorf("discovery to %s: %d packets, want 1", ip, got.discovery[node(ip)])
		}
	}
	// Each node got the same packets: every one went to both.
	for _, u := range []uint16{1, 9} {
		a, b := got.data[fmt.Sprintf("%d@%s", u, node(nodes[0]))], got.data[fmt.Sprintf("%d@%s", u, node(nodes[1]))]
		if a != b {
			t.Errorf("universe %d: %d packets to one node, %d to the other", u, a, b)
		}
	}
	c.mu.Lock()
	for _, to := range c.to {
		if to != node(nodes[0]) && to != node(nodes[1]) {
			t.Errorf("a packet went to %s", to)
		}
	}
	c.mu.Unlock()
	if st := s.State(); st.Running || st.SendTo != SendMulticast || len(st.Destinations) != 0 {
		t.Errorf("state after Stop: %+v", st)
	}
}

// The same sender multicasts again after a unicast run: one packet per universe, to its group.
func TestMulticastAfterUnicast(t *testing.T) {
	s, c := NewSender(), &capture{}
	s.write = c.write
	_ = s.Set(2, map[int]byte{1: 1})
	if err := s.StartUnicast([]string{"10.0.0.5"}, 100, ""); err != nil {
		t.Fatal(err)
	}
	time.Sleep(60 * time.Millisecond)
	s.Stop()
	c.mu.Lock()
	c.pkts, c.to = nil, nil
	c.mu.Unlock()
	if err := s.Start("test0", 100, ""); err != nil {
		t.Fatal(err)
	}
	if st := s.State(); st.SendTo != SendMulticast || len(st.Destinations) != 0 || st.Interface != "test0" {
		t.Errorf("state: %+v", st)
	}
	time.Sleep(100 * time.Millisecond)
	s.Stop()
	got := c.sent()
	if got.data["2@"+group(2)] < 3 || got.terminated["2@"+group(2)] != 3 || got.discovery[group(DiscoveryUniverse)] != 1 {
		t.Errorf("multicast: %+v", got)
	}
	if len(got.data) != 1 || len(got.terminated) != 1 || len(got.discovery) != 1 {
		t.Errorf("packets to more than the groups: %+v", got)
	}
}

func TestUnicastTargets(t *testing.T) {
	old := localBroadcast
	localBroadcast = func(ip net.IP) bool { return ip.Equal(net.IPv4(192, 168, 1, 255)) }
	defer func() { localBroadcast = old }()
	many := []string{}
	for i := 1; i <= MaxUnicast+1; i++ {
		many = append(many, fmt.Sprintf("10.0.%d.%d", i/250, i%250+1))
	}
	for _, bad := range [][]string{
		nil, {}, {""}, {"node"}, {"::1"}, {"fe80::1"}, {"::ffff:10.0.0.5"}, {"10.0.0.5", "239.255.0.1"},
		{"255.255.255.255"}, {"0.0.0.0"}, {"192.168.1.255"}, many,
	} {
		if to, err := UnicastTargets(bad); err == nil {
			t.Errorf("%q was accepted as %v", bad, to)
		}
	}
	// x.x.x.255 and x.x.x.0 are ordinary nodes on a /16 or /8, when they are not this computer's broadcast.
	to, err := UnicastTargets([]string{"2.0.1.0", "192.168.2.255", "2.0.1.0", "127.0.0.1"})
	if err != nil || len(to) != 3 || to[0].String() != "2.0.1.0" || to[1].String() != "192.168.2.255" || len(to[0]) != 4 {
		t.Errorf("got %v, %v", to, err)
	}
	if _, err := UnicastTargets(many[:MaxUnicast]); err != nil {
		t.Errorf("%d nodes: %v", MaxUnicast, err)
	}
}

// One node that cannot be reached stays in the banner while the others take the packets.
func TestUnicastErrorStaysUntilThatNodeAnswers(t *testing.T) {
	s, c := NewSender(), &capture{fail: map[string]error{"10.0.0.6": errors.New("no route to host")}}
	s.write = c.write
	_ = s.Set(1, nil)
	if err := s.StartUnicast([]string{"10.0.0.5", "10.0.0.6", "10.0.0.7"}, 100, ""); err != nil {
		t.Fatal(err)
	}
	defer s.Stop()
	time.Sleep(80 * time.Millisecond)
	if e := s.State().Error; !strings.Contains(e, "10.0.0.6") || !strings.Contains(e, "no route to host") {
		t.Errorf("error %q", e)
	}
	if got := c.sent(); got.data["1@"+node("10.0.0.5")] == 0 || got.data["1@"+node("10.0.0.7")] == 0 {
		t.Errorf("the other nodes: %+v", got.data)
	}
	c.mu.Lock()
	c.fail = nil
	c.mu.Unlock()
	time.Sleep(80 * time.Millisecond)
	if e := s.State().Error; e != "" {
		t.Errorf("error %q after the node answered", e)
	}
}

func TestUnicastRoute(t *testing.T) {
	o, c := testOutput(t)
	mux := http.NewServeMux()
	Mount(mux)
	srv := httptest.NewServer(mux)
	defer srv.Close()
	post := func(path, body string) (int, string) {
		t.Helper()
		res, err := http.Post(srv.URL+path, "application/json", strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var sb strings.Builder
		_ = res.Write(&sb)
		return res.StatusCode, sb.String()
	}
	if code, body := post("/api/sacn/out/levels", `{"universe":4,"set":[[1,200]]}`); code != 200 {
		t.Fatalf("levels: %d %s", code, body)
	}
	for _, s := range []struct {
		body string
		code int
		want string
	}{
		{`{"sendTo":"broadcast","priority":100}`, 400, "multicast or unicast"},
		{`{"sendTo":"unicast","priority":100}`, 400, "no node to send to"},
		{`{"sendTo":"unicast","destinations":["239.255.0.4"],"priority":100}`, 400, "cannot be sent to"},
		{`{"sendTo":"unicast","destinations":["10.0.0.5","x"],"priority":100}`, 400, "not an IPv4 address"},
		{`{"sendTo":"unicast","destinations":["10.0.0.5","10.0.0.6"],"priority":90,"name":"iPad"}`, 200,
			`"running":true,"priority":90,"name":"iPad","interface":"","sendTo":"unicast","destinations":["10.0.0.5","10.0.0.6"]`},
	} {
		if code, body := post("/api/sacn/out/start", s.body); code != s.code || !strings.Contains(body, s.want) {
			t.Errorf("start %s: %d, want %d with %q in\n%s", s.body, code, s.code, s.want, body)
		}
	}
	time.Sleep(80 * time.Millisecond)
	if got := c.sent(); got.data["4@"+node("10.0.0.5")] == 0 || got.data["4@"+node("10.0.0.6")] == 0 || got.data["4@"+group(4)] != 0 {
		t.Errorf("on the wire: %+v", got.data)
	}
	if s := loadSettings(); s.SendTo != SendUnicast || s.Name != "iPad" {
		t.Errorf("saved %+v", s)
	}
	// Stopped, the page is offered the choice it saved.
	if code, body := post("/api/sacn/out/stop", "{}"); code != 200 || !strings.Contains(body, `"running":false`) || !strings.Contains(body, `"sendTo":"unicast"`) {
		t.Errorf("stop: %d %s", code, body)
	}
	if st := o.state(); st.SendTo != SendUnicast {
		t.Errorf("state after stop: %+v", st.SenderState)
	}
}
