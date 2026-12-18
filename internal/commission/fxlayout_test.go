package commission

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestFxLayout(t *testing.T) {
	old := fxLayoutPath
	file := filepath.Join(t.TempDir(), "sub", "layout.json")
	fxLayoutPath = func() string { return file }
	defer func() { fxLayoutPath = old }()

	a, b := "7A70:00000001", "7A70:00000002"
	all, err := changeFxLayout(map[string]FxPos{a: {0, 0}, b: {1, 0}}, nil)
	if err != nil || len(all) != 2 {
		t.Fatalf("place: %v %v", all, err)
	}
	// Swapping two fixtures in one change is fine; landing on a cell another keeps is not.
	if _, err := changeFxLayout(map[string]FxPos{a: {1, 0}, b: {0, 0}}, nil); err != nil {
		t.Errorf("swap: %v", err)
	}
	if _, err := changeFxLayout(map[string]FxPos{a: {0, 0}}, nil); err == nil || !strings.Contains(err.Error(), "would hold both") {
		t.Errorf("onto a taken cell: %v", err)
	}
	for uid, p := range map[string]FxPos{"nope": {0, 5}, a: {fxLayoutCols, 0}, b: {0, -1}} {
		if _, err := changeFxLayout(map[string]FxPos{uid: p}, nil); err == nil {
			t.Errorf("%s at %v was taken", uid, p)
		}
	}
	// A refused change saved nothing, and the file reads back.
	all, err = changeFxLayout(nil, nil)
	if err != nil || all[a] != (FxPos{1, 0}) || all[b] != (FxPos{0, 0}) {
		t.Errorf("read back: %v %v", all, err)
	}
	if all, _ = changeFxLayout(nil, []string{a}); len(all) != 1 {
		t.Errorf("remove: %v", all)
	}
}
