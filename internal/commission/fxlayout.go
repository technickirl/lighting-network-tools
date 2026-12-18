package commission

// The fixture layout: where each RDM fixture sits on the Fixtures › By universe
// layout view, as a cell on a grid, keyed by the fixture's RDM UID. It is the
// operator's drawing of the rig and nothing more: no device is asked or told
// anything here. One file in the user's config folder, beside the group profiles
// (fixture-layout.json; LUMINEX_LAYOUT_FILE overrides the path), so the laptop and
// an iPad on the same tool see one layout.

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sync"
)

const (
	fxLayoutCols = 200   // cells across
	fxLayoutRows = 200   // cells down
	fxLayoutMax  = 20000 // fixtures kept
)

// FxPos is a fixture's cell: X across from the left, Y down from the top, from 0.
type FxPos struct {
	X int `json:"x"`
	Y int `json:"y"`
}

var (
	fxLayoutMu  sync.Mutex
	fxLayoutUID = regexp.MustCompile(`^[0-9A-F]{4}:[0-9A-F]{8}$`)
)

// fxLayoutPath is a variable so tests can point it at a temporary file.
var fxLayoutPath = func() string {
	if p := os.Getenv("LUMINEX_LAYOUT_FILE"); p != "" {
		return p
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = "."
	}
	return filepath.Join(dir, "luminex-commission", "fixture-layout.json")
}

func loadFxLayout() (map[string]FxPos, error) {
	b, err := os.ReadFile(fxLayoutPath())
	if os.IsNotExist(err) {
		return map[string]FxPos{}, nil
	}
	if err != nil {
		return nil, err
	}
	all := map[string]FxPos{}
	if err := json.Unmarshal(b, &all); err != nil {
		return nil, fmt.Errorf("%s is not a fixture layout: %w", fxLayoutPath(), err)
	}
	return all, nil
}

// changeFxLayout places and removes fixtures in one step and answers with the whole
// layout. A cell holds one fixture: placing onto a cell another fixture keeps (one
// not moved or removed in the same change) is refused, and nothing is saved.
func changeFxLayout(set map[string]FxPos, remove []string) (map[string]FxPos, error) {
	fxLayoutMu.Lock()
	defer fxLayoutMu.Unlock()
	all, err := loadFxLayout()
	if err != nil {
		return nil, err
	}
	if len(set) == 0 && len(remove) == 0 {
		return all, nil
	}
	for _, uid := range remove {
		delete(all, uid)
	}
	for uid, p := range set {
		if !fxLayoutUID.MatchString(uid) {
			return nil, fmt.Errorf("%q is not an RDM UID", uid)
		}
		if p.X < 0 || p.X >= fxLayoutCols || p.Y < 0 || p.Y >= fxLayoutRows {
			return nil, fmt.Errorf("%s: cell %d, %d is off the layout (%d by %d cells)", uid, p.X+1, p.Y+1, fxLayoutCols, fxLayoutRows)
		}
		all[uid] = p
	}
	if len(all) > fxLayoutMax {
		return nil, fmt.Errorf("the layout holds %d fixtures at most", fxLayoutMax)
	}
	at := map[FxPos]string{}
	for uid, p := range all {
		if other, taken := at[p]; taken {
			return nil, fmt.Errorf("cell %d, %d would hold both %s and %s", p.X+1, p.Y+1, other, uid)
		}
		at[p] = uid
	}
	p := fxLayoutPath()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return nil, err
	}
	b, err := json.MarshalIndent(all, "", " ")
	if err != nil {
		return nil, err
	}
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return nil, err
	}
	return all, os.Rename(tmp, p)
}

func handleFxLayout(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Set    map[string]FxPos `json:"set"`
		Remove []string         `json:"remove"`
	}
	if r.Method == http.MethodPost {
		if err := readJSON(r, &body); err != nil {
			writeJSON(w, 400, map[string]string{"error": "that is not a layout change: " + err.Error()})
			return
		}
	}
	all, err := changeFxLayout(body.Set, body.Remove)
	if err != nil {
		writeJSON(w, 400, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, 200, map[string]any{"positions": all, "cols": fxLayoutCols, "rows": fxLayoutRows})
}
