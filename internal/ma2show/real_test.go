package ma2show

import (
	"fmt"
	"os"
	"testing"
)

// TestRealShow reads a real show file when MA2_SHOW_FILE names one, and prints what
// it found. Real show files hold people's names and productions, so none is kept in
// this repository.
func TestRealShow(t *testing.T) {
	path := os.Getenv("MA2_SHOW_FILE")
	if path == "" {
		t.Skip("MA2_SHOW_FILE not set")
	}
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	s, err := Read(f)
	if err != nil {
		t.Fatal(err)
	}
	types := map[string]int{}
	for _, fx := range s.Fixtures {
		types[fx.Type+" | "+fx.Mode]++
	}
	fmt.Printf("%d fixtures, %d types in use, %d layouts\n", len(s.Fixtures), len(types), len(s.Layouts))
	if os.Getenv("MA2_SHOW_DUMP") != "" {
		for _, fx := range s.Fixtures {
			fmt.Printf("%s,%s,%d,%d,%d,%d,%d,%d,%s,%s\n", fx.Layer, fx.Name, fx.FixID, fx.ChanID, fx.Universe, fx.Address, fx.Subs, fx.Channels, fx.Type, fx.Mode)
		}
	}
	for _, l := range s.Layouts {
		fmt.Printf("%3d %-40s listed %4d read %4d partial %v\n", l.Number, l.Name, l.Listed, len(l.Cells), l.Partial)
	}
}
