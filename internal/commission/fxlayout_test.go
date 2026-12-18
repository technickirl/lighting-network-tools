package commission

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestFxLayouts(t *testing.T) {
	old := fxLayoutPath
	file := filepath.Join(t.TempDir(), "sub", "layouts.json")
	fxLayoutPath = func() string { return file }
	defer func() { fxLayoutPath = old }()

	l := FxLayout{Name: " Front truss ", Squares: []FxSquare{{X: 0, Y: 0, Universe: 1, Address: 1, Footprint: 10}, {X: 1, Y: 0, Universe: 1, Address: 11, Footprint: 10}}}
	id, err := saveFxLayout(l)
	if err != nil || id != "L1" {
		t.Fatalf("save: %q %v", id, err)
	}
	if _, err := saveFxLayout(FxLayout{Name: "front TRUSS"}); err == nil || !strings.Contains(err.Error(), "already a layout") {
		t.Errorf("a second layout of that name: %v", err)
	}
	// Replacing by ID keeps the ID; an ID that is gone is refused.
	l.ID, l.Name = id, "Front"
	l.Squares = append(l.Squares, FxSquare{X: 2, Y: 0, Universe: 2, Address: 503, Footprint: 10})
	if got, err := saveFxLayout(l); err != nil || got != id {
		t.Errorf("replace: %q %v", got, err)
	}
	if _, err := saveFxLayout(FxLayout{ID: "L9", Name: "Gone"}); err == nil {
		t.Error("a layout that was deleted was saved again")
	}
	bad := map[string]FxSquare{
		"off the layout":     {X: fxLayoutCols, Universe: 1, Address: 1},
		"universes run":      {Universe: 0, Address: 1},
		"addresses run":      {Universe: 1, Address: 513},
		"past 512":           {X: 5, Universe: 1, Address: 510, Footprint: 4},
		"two squares are on": {X: 0, Y: 0, Universe: 3, Address: 1},
		"two squares are u":  {X: 9, Y: 9, Universe: 1, Address: 11},
	}
	for want, s := range bad {
		b := FxLayout{Name: "Bad", Squares: append([]FxSquare{{X: 0, Y: 0, Universe: 1, Address: 11}}, s)}
		if _, err := saveFxLayout(b); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", want, err)
		}
	}

	// A fixture is on one square at a time.
	a := "7A70:00000001"
	if err := placeFx(1, 1, a); err != nil {
		t.Fatal(err)
	}
	if err := placeFx(1, 11, a); err != nil {
		t.Fatal(err)
	}
	if err := placeFx(1, 11, "nope"); err == nil {
		t.Error("a UID that is not one was placed")
	}
	f, err := loadFxLayouts()
	if err != nil || len(f.Layouts) != 1 || len(f.Layouts[0].Squares) != 3 || len(f.Placed) != 1 || f.Placed["1.11"] != a {
		t.Fatalf("read back: %+v %v", f, err)
	}
	if err := placeFx(1, 11, ""); err != nil {
		t.Fatal(err)
	}
	if err := deleteFxLayout(id); err != nil {
		t.Fatal(err)
	}
	if f, _ = loadFxLayouts(); len(f.Layouts) != 0 || len(f.Placed) != 0 {
		t.Errorf("after delete: %+v", f)
	}
}
