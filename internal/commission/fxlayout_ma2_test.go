package commission

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

// A file that is not a show is refused with a reason, whatever it is. Reading a show
// is tested where the reader is (internal/ma2show).
func TestMa2ShowRefusesOtherFiles(t *testing.T) {
	for name, body := range map[string]string{
		"nothing":  "",
		"xml":      `<?xml version="1.0"?><MA><Layout name="front"/></MA>`,
		"bad gzip": "\x1f\x8b\x08 not gzip at all",
		"no patch": "MA DATA\x00" + strings.Repeat("\x00", 400),
	} {
		rec := httptest.NewRecorder()
		handleMa2Show(rec, httptest.NewRequest("POST", "/api/fixture-layouts/ma2show", strings.NewReader(body)))
		var got struct{ Error string }
		if rec.Code != 400 || json.Unmarshal(rec.Body.Bytes(), &got) != nil || got.Error == "" {
			t.Errorf("%s: HTTP %d %s", name, rec.Code, rec.Body)
		}
	}
}
