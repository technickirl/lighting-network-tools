package luminex

import (
	"testing"
	"time"
)

// A host app's browser (the iPad's NWBrowser) replaces the raw socket, and its
// TXT records become Devices exactly as mDNS ones do.
func TestExternalBrowser(t *testing.T) {
	defer func() {
		externalBrowse = nil
		backendMu.Lock()
		backendName, backendNote = "", ""
		backendMu.Unlock()
	}()
	var asked time.Duration
	SetExternalBrowser("test", func(d time.Duration) ([]ExternalService, error) {
		asked = d
		txt := map[string]string{"product_type": "LumiNode12", "serial": "LUM000000001", "mac": "00:00:5e:00:53:01",
			"device_name": "Node A", "ip_address": "192.168.1.20/16"}
		return []ExternalService{
			{Instance: "LUM000000001", Txt: txt},
			{Instance: "LUM000000001 (2)", Txt: txt}, // the same device on a second interface
		}, nil
	})
	if got := DiscoveryInfo().Backend; got != "external" {
		t.Fatalf("backend %q, want external", got)
	}
	devs, err := Scan(3 * time.Second)
	if err != nil {
		t.Fatal(err)
	}
	if asked != 3*time.Second {
		t.Errorf("browser asked for %v", asked)
	}
	if len(devs) != 1 {
		t.Fatalf("%d devices, want 1: %+v", len(devs), devs)
	}
	d := devs[0]
	if d.IP != "192.168.1.20" || d.Serial != "LUM000000001" || d.ID != "LUM000000001" {
		t.Errorf("device %+v", d)
	}
	if d.RawTxt == "" {
		t.Error("RawTxt empty")
	}
}
