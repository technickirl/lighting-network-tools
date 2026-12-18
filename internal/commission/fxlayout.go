package commission

// Fixture layouts: drawings of the rig made before the fixtures are addressed. A
// layout is a grid of squares, each one a place a fixture hangs and the universe
// and DMX address the fixture there is to have. On Fixtures › Layout the operator
// drops each fixture found over RDM on its square, and the page sends that fixture
// the square's address (the write is the Configure page's own, per fixture).
//
// Which fixture sits on which square is kept apart from the drawings, by universe
// and address: a fixture placed on universe 2, address 33 shows as placed on every
// layout that has that square. Nothing here talks to a device.
//
// One file in the user's config folder, beside the group profiles
// (fixture-layouts.json; LUMINEX_LAYOUT_FILE overrides the path), so the laptop
// and an iPad on the same tool see the same layouts.

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

const (
	fxLayoutCols    = 200  // cells across
	fxLayoutRows    = 200  // cells down
	fxLayoutMax     = 50   // layouts kept
	fxLayoutSquares = 5000 // squares in one layout
)

// FxSquare is one place on a layout: its cell (X across, Y down, from 0), and the
// universe and address the fixture there is to have. Footprint is how many channels
// it takes, 0 when not said.
type FxSquare struct {
	X         int    `json:"x"`
	Y         int    `json:"y"`
	Universe  int    `json:"universe"`
	Address   int    `json:"address"`
	Footprint int    `json:"footprint"`
	Label     string `json:"label,omitempty"`
}

// FxLayout is one drawing.
type FxLayout struct {
	ID      string     `json:"id"`
	Name    string     `json:"name"`
	Squares []FxSquare `json:"squares"`
}

type fxLayoutFile struct {
	Layouts []FxLayout `json:"layouts"`
	// Placed maps "universe.address" to the RDM UID of the fixture put there.
	Placed map[string]string `json:"placed"`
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
	return filepath.Join(dir, "luminex-commission", "fixture-layouts.json")
}

func loadFxLayouts() (*fxLayoutFile, error) {
	f := &fxLayoutFile{Layouts: []FxLayout{}, Placed: map[string]string{}}
	b, err := os.ReadFile(fxLayoutPath())
	if os.IsNotExist(err) {
		return f, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, f); err != nil {
		return nil, fmt.Errorf("%s is not a file of fixture layouts: %w", fxLayoutPath(), err)
	}
	if f.Layouts == nil {
		f.Layouts = []FxLayout{}
	}
	if f.Placed == nil {
		f.Placed = map[string]string{}
	}
	for i := range f.Layouts {
		if f.Layouts[i].Squares == nil {
			f.Layouts[i].Squares = []FxSquare{}
		}
	}
	return f, nil
}

// writeFxLayouts replaces the file in one step, so a crash cannot leave half a file.
func writeFxLayouts(f *fxLayoutFile) error {
	p := fxLayoutPath()
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	b, err := json.Marshal(f)
	if err != nil {
		return err
	}
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

func (l *FxLayout) validate() error {
	l.Name = strings.TrimSpace(l.Name)
	if l.Name == "" || len(l.Name) > 60 {
		return fmt.Errorf("a layout needs a name of up to 60 characters")
	}
	if len(l.Squares) > fxLayoutSquares {
		return fmt.Errorf("a layout holds %d squares at most", fxLayoutSquares)
	}
	if l.Squares == nil {
		l.Squares = []FxSquare{}
	}
	cells, addrs := map[[2]int]bool{}, map[[2]int]bool{}
	for i := range l.Squares {
		s := &l.Squares[i]
		s.Label = strings.TrimSpace(s.Label)
		switch {
		case s.X < 0 || s.X >= fxLayoutCols || s.Y < 0 || s.Y >= fxLayoutRows:
			return fmt.Errorf("a square at cell %d, %d is off the layout (%d by %d cells)", s.X+1, s.Y+1, fxLayoutCols, fxLayoutRows)
		case s.Universe < 1 || s.Universe > 63999:
			return fmt.Errorf("universe %d: universes run from 1 to 63999", s.Universe)
		case s.Address < 1 || s.Address > 512:
			return fmt.Errorf("universe %d, address %d: addresses run from 1 to 512", s.Universe, s.Address)
		case s.Footprint < 0 || s.Address+max(s.Footprint, 1)-1 > 512:
			return fmt.Errorf("universe %d, address %d: its %d channels would run past 512", s.Universe, s.Address, s.Footprint)
		case len(s.Label) > 40:
			return fmt.Errorf("a square's label is longer than 40 characters")
		case cells[[2]int{s.X, s.Y}]:
			return fmt.Errorf("two squares are on cell %d, %d", s.X+1, s.Y+1)
		case addrs[[2]int{s.Universe, s.Address}]:
			return fmt.Errorf("two squares are universe %d, address %d", s.Universe, s.Address)
		}
		cells[[2]int{s.X, s.Y}], addrs[[2]int{s.Universe, s.Address}] = true, true
	}
	return nil
}

// saveFxLayout adds a layout (no ID yet) or replaces the one with its ID, and answers with its ID.
func saveFxLayout(l FxLayout) (string, error) {
	fxLayoutMu.Lock()
	defer fxLayoutMu.Unlock()
	if err := l.validate(); err != nil {
		return "", err
	}
	f, err := loadFxLayouts()
	if err != nil {
		return "", err
	}
	at, top := -1, 0
	for i, o := range f.Layouts {
		if n, _ := strconv.Atoi(strings.TrimPrefix(o.ID, "L")); n > top {
			top = n
		}
		if o.ID == l.ID && l.ID != "" {
			at = i
		} else if strings.EqualFold(o.Name, l.Name) {
			return "", fmt.Errorf("there is already a layout called %q", o.Name)
		}
	}
	switch {
	case at >= 0:
		f.Layouts[at] = l
	case l.ID != "":
		return "", fmt.Errorf("that layout is no longer there: it was deleted on another screen")
	case len(f.Layouts) >= fxLayoutMax:
		return "", fmt.Errorf("the tool keeps %d layouts at most: delete one first", fxLayoutMax)
	default:
		l.ID = "L" + strconv.Itoa(top+1)
		f.Layouts = append(f.Layouts, l)
	}
	return l.ID, writeFxLayouts(f)
}

func deleteFxLayout(id string) error {
	fxLayoutMu.Lock()
	defer fxLayoutMu.Unlock()
	f, err := loadFxLayouts()
	if err != nil {
		return err
	}
	keep := f.Layouts[:0]
	for _, o := range f.Layouts {
		if o.ID != id {
			keep = append(keep, o)
		}
	}
	f.Layouts = keep
	return writeFxLayouts(f)
}

// placeFx records that the fixture with that UID is on the square at universe and
// address, taking it off any other square; an empty UID clears the square.
func placeFx(universe, address int, uid string) error {
	fxLayoutMu.Lock()
	defer fxLayoutMu.Unlock()
	if universe < 1 || universe > 63999 || address < 1 || address > 512 {
		return fmt.Errorf("universe %d, address %d is not a square", universe, address)
	}
	if uid != "" && !fxLayoutUID.MatchString(uid) {
		return fmt.Errorf("%q is not an RDM UID", uid)
	}
	f, err := loadFxLayouts()
	if err != nil {
		return err
	}
	key := strconv.Itoa(universe) + "." + strconv.Itoa(address)
	if uid == "" {
		delete(f.Placed, key)
	} else {
		for k, v := range f.Placed {
			if v == uid {
				delete(f.Placed, k)
			}
		}
		f.Placed[key] = uid
	}
	return writeFxLayouts(f)
}

func handleFxLayouts(w http.ResponseWriter, r *http.Request) {
	fail := func(err error) { writeJSON(w, 400, map[string]string{"error": err.Error()}) }
	id := ""
	switch r.PathValue("do") {
	case "save":
		var l FxLayout
		if err := readJSON(r, &l); err != nil {
			fail(fmt.Errorf("that is not a layout: %v", err))
			return
		}
		var err error
		if id, err = saveFxLayout(l); err != nil {
			fail(err)
			return
		}
	case "delete":
		var body struct {
			ID string `json:"id"`
		}
		if err := readJSON(r, &body); err != nil {
			fail(err)
			return
		}
		if err := deleteFxLayout(body.ID); err != nil {
			fail(err)
			return
		}
	case "place":
		var body struct {
			Universe int    `json:"universe"`
			Address  int    `json:"address"`
			UID      string `json:"uid"`
		}
		if err := readJSON(r, &body); err != nil {
			fail(err)
			return
		}
		if err := placeFx(body.Universe, body.Address, body.UID); err != nil {
			fail(err)
			return
		}
	case "":
	default:
		writeJSON(w, 404, map[string]string{"error": "not found"})
		return
	}
	fxLayoutMu.Lock()
	f, err := loadFxLayouts()
	fxLayoutMu.Unlock()
	if err != nil {
		fail(err)
		return
	}
	writeJSON(w, 200, map[string]any{"layouts": f.Layouts, "placed": f.Placed, "id": id, "cols": fxLayoutCols, "rows": fxLayoutRows})
}
