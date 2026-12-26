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
	if err != nil || id == "" {
		t.Fatalf("save: %q %v", id, err)
	}
	if _, err := saveFxLayout(FxLayout{Name: "front TRUSS"}); err == nil || !strings.Contains(err.Error(), "already a layout") {
		t.Errorf("a second layout of that name: %v", err)
	}
	// Replacing by ID keeps the ID; an ID that is gone is refused.
	l.Revision = 1
	l.ID, l.Name = id, "Front"
	l.Squares = append(l.Squares, FxSquare{X: 2, Y: 0, Universe: 2, Address: 503, Footprint: 10})
	if got, err := saveFxLayout(l); err != nil || got != id {
		t.Errorf("replace: %q %v", got, err)
	}
	if _, err := saveFxLayout(l); err == nil {
		t.Fatal("stale edit accepted")
	}
	if err := deleteFxLayout(id, 1); err == nil {
		t.Fatal("stale delete accepted")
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

	// A fixture with cells is a block: it must hold its cells and not sit on another square.
	block := FxSquare{X: 4, Y: 4, W: 4, H: 2, Universe: 9, Address: 1, Footprint: 66, Profile: " Test Panel mode 32 ", Cells: []FxCell{{X: 3, Y: 0, N: 1, Channel: 1}, {X: 2, Y: 0, N: 2, Channel: 9}, {N: 9, Control: true}, {N: 10, Control: true}}}
	if _, err := saveFxLayout(FxLayout{Name: "Blocks", Squares: []FxSquare{block, {X: 8, Y: 5, Universe: 9, Address: 71}}}); err != nil {
		t.Errorf("a block beside a square: %v", err)
	}
	for want, sq := range map[string][]FxSquare{
		"two squares are on cell 8, 6": {block, {X: 7, Y: 5, Universe: 9, Address: 71}},
		"its cells do not fit":         {{X: 0, Y: 0, W: 2, H: 1, Universe: 9, Address: 1, Cells: []FxCell{{X: 2, Y: 0, N: 1}}}},
		"256 cells in all":             {{X: 0, Y: 0, W: 64, H: 5, Universe: 9, Address: 1}},
		"off the layout":               {{X: fxLayoutCols - 2, Y: 0, W: 4, H: 1, Universe: 9, Address: 1}},
		"fixture type is longer":       {{X: 0, Y: 0, Universe: 9, Address: 1, Profile: strings.Repeat("x", 201)}},
	} {
		if _, err := saveFxLayout(FxLayout{Name: "Bad blocks", Squares: sq}); err == nil || !strings.Contains(err.Error(), want) {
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
	if err != nil || len(f.Layouts) != 2 || len(f.Layouts[0].Squares) != 3 || len(f.Placed) != 1 || f.Placed["1.11"] != a {
		t.Fatalf("read back: %+v %v", f, err)
	}
	// Several at once: a fixture moves off its old square, and a bad one stops them all.
	b := "7A70:00000002"
	if err := placeFxMany([]FxPlace{{1, 1, a}, {1, 11, b}}); err != nil {
		t.Fatal(err)
	}
	if err := placeFxMany([]FxPlace{{2, 503, a}, {1, 600, b}}); err == nil {
		t.Error("an address past 512 was placed")
	}
	if f, _ = loadFxLayouts(); len(f.Placed) != 2 || f.Placed["1.1"] != a || f.Placed["1.11"] != b {
		t.Fatalf("after placing two: %+v", f.Placed)
	}
	if err := placeFxMany([]FxPlace{{1, 1, ""}, {1, 11, a}}); err != nil {
		t.Fatal(err)
	}
	if f, _ = loadFxLayouts(); len(f.Placed) != 1 || f.Placed["1.11"] != a {
		t.Fatalf("after moving one onto the other: %+v", f.Placed)
	}
	if err := placeFx(1, 11, ""); err != nil {
		t.Fatal(err)
	}
	if err := deleteFxLayout(id, 2); err != nil {
		t.Fatal(err)
	}
	if err := deleteFxLayout(f.Layouts[1].ID, 1); err != nil {
		t.Fatal(err)
	}
	if f, _ = loadFxLayouts(); len(f.Layouts) != 0 || len(f.Placed) != 0 {
		t.Errorf("after delete: %+v", f)
	}
}

func TestLayoutIDSurvivesDeletion(t *testing.T) {
	old := fxLayoutPath
	path := filepath.Join(t.TempDir(), "layouts.json")
	fxLayoutPath = func() string { return path }
	t.Cleanup(func() { fxLayoutPath = old })
	a, err := saveFxLayout(FxLayout{Name: "Front"})
	if err != nil {
		t.Fatal(err)
	}
	if err = deleteFxLayout(a, 1); err != nil {
		t.Fatal(err)
	}
	b, err := saveFxLayout(FxLayout{Name: "Back"})
	if err != nil || a == b {
		t.Fatalf("new ID %q, previous %q, error %v", b, a, err)
	}
	if _, err = saveFxLayout(FxLayout{ID: a, Revision: 1, Name: "Stale"}); err == nil {
		t.Fatal("deleted layout overwritten")
	}
}
