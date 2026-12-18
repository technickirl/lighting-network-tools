package commission

import "testing"

func TestGen2Ports(t *testing.T) {
	ports := `[
		{"port_number":2,"legend":"FOH","enabled":true,"link_state":"1gbps fdx","member_of":{"type":"group","id":2}},
		{"port_number":1,"enabled":true,"link_state":"down","member_of":{"type":"group","id":1}},
		{"port_number":3,"enabled":false,"link_state":"down","member_of":{"type":"trunk","id":1}},
		{"port_number":4,"link_state":"unknown","member_of":{"type":"group","id":9}}]`
	groups := `[{"group_id":1,"name":"Management","color":"#325197"},{"group_id":2,"name":"Lighting","color":"#E80000"}]`
	poe := `[{"port_number":2,"indication":"sourcing"},{"port_number":1,"indication":"enabled"},{"port_number":4,"indication":"error"}]`
	got, err := gen2Ports(ports, groups, poe)
	if err != nil || len(got) != 4 {
		t.Fatalf("%v %+v", err, got)
	}
	want := []SwitchPort{
		{Port: 1, Link: "down", Group: "Management", Color: "#325197"},
		{Port: 2, Legend: "FOH", Link: "up", Speed: "1gbps fdx", Group: "Lighting", Color: "#E80000", PoE: "sourcing"},
		{Port: 3, Link: "down", Disabled: true, Group: "Trunk 1", Trunk: true},
		{Port: 4, PoE: "error"}, // link not known, group not in the list
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("port %d: got %+v, want %+v", i+1, got[i], want[i])
		}
	}
	// No groups and no PoE answer: still a strip.
	if got, err := gen2Ports(ports, "", ""); err != nil || len(got) != 4 || got[1].Color != "" || got[1].Link != "up" {
		t.Errorf("without groups: %v %+v", err, got)
	}
	if _, err := gen2Ports(`{"error":"x"}`, "", ""); err == nil {
		t.Error("a reply that is not a list should fail")
	}
}

func TestGen1Ports(t *testing.T) {
	groups, err := parseGen1Groups(realGroups) // ports 1-10 in Management, 4 and 5 also in Show Net
	if err != nil {
		t.Fatal(err)
	}
	got := gen1Ports("1/a/1/x/Up|2/a/1/x/Down|4/a/1|junk|", groups)
	if len(got) != 3 {
		t.Fatalf("%+v", got)
	}
	if got[0].Link != "up" || got[1].Link != "down" || got[2].Link != "" {
		t.Errorf("links: %+v", got)
	}
	if got[0].Group != "Management" || got[0].Color != "#325197" || got[2].Group != "Show Net" || got[2].Color != "#32CD32" {
		t.Errorf("groups: %+v", got)
	}
}
