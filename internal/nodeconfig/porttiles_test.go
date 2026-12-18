package nodeconfig

import (
	"encoding/json"
	"testing"
)

func objs(t *testing.T, s string) []obj {
	t.Helper()
	var out []obj
	if err := json.Unmarshal([]byte(s), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestPortTiles(t *testing.T) {
	ios := objs(t, `[
		{"id":100000,"io_class":"dmx","io_type":"output","port_number":0,"rdm":true},
		{"id":100001,"io_class":"dmx","io_type":"output","port_number":1,"rdm":false},
		{"id":100002,"io_class":"dmx","io_type":"output","port_number":2},
		{"id":100003,"io_class":"dmx","io_type":"input","port_number":3},
		{"id":100004,"io_class":"dmx","io_type":"output","port_number":4},
		{"id":1,"io_class":"sacn","io_type":"input","universe":5,"priority":100},
		{"id":2,"io_class":"artnet","io_type":"input","universe":7},
		{"id":3,"io_class":"sacn","io_type":"input","universe":9},
		{"id":4,"io_class":"sacn","io_type":"output","universe":20}]`)
	pbs := objs(t, `[
		{"id":0,"name":"A","mode":"reroute","inputs":{"0":1},"outputs":{"0":100000},"colors":["#00ffa1"]},
		{"id":1,"name":"B","mode":"reroute","inputs":{"0":2},"outputs":{"0":100001},"colors":["#111111","#222222","#333333"]},
		{"id":2,"name":"C","mode":"htp","inputs":{"0":1,"1":3},"outputs":{"0":100002}},
		{"id":3,"name":"D","mode":"reroute","inputs":{"0":100003},"outputs":{"0":4}},
		{"id":4,"name":"","mode":"none","inputs":{},"outputs":{}}]`)
	ports := objs(t, `[
		{"stream_activity_state":"streaming"},{"stream_activity_state":"idle"},
		{"stream_activity_state":"streaming_continues","broken":true}]`)
	got := portTiles(pbs, ios, ports)
	if len(got) != 5 {
		t.Fatalf("%d tiles, want 5", len(got))
	}
	want := []struct {
		short, source, state string
		rdm, broken          bool
		colors               int
	}{
		{"5", "sACN U5 (prio 100)", "streaming", true, false, 1},
		{"A7", "Art-Net U7", "idle", false, false, 2},
		{"HTP", "sACN U5 (prio 100) + sACN U9", "streaming_continues", false, true, 0},
		{"IN", "DMX in", "", false, false, 0}, // no port state read for it
		{"", "", "", false, false, 0},         // in no block
	}
	for i, w := range want {
		g := got[i]
		if g.Port != i+1 || g.Short != w.short || g.Source != w.source || g.State != w.state || g.RDM != w.rdm || g.Broken != w.broken || len(g.Colors) != w.colors {
			t.Errorf("port %d: got %+v, want %+v", i+1, g, w)
		}
	}
	if got[3].Dir != "input" || got[0].Block != "A (REROUTE)" {
		t.Errorf("dir %q block %q", got[3].Dir, got[0].Block)
	}
	// Firmware with no /api/dmx/ports: tiles without a state.
	if g := portTiles(pbs, ios, nil); len(g) != 5 || g[0].State != "" || g[0].Short != "5" {
		t.Errorf("no port state: %+v", g)
	}
}
