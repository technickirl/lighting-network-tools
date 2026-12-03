//go:build tools

package lntmobile

// gomobile bind needs golang.org/x/mobile in go.mod; this keeps go mod tidy from
// removing it. Never built.
import _ "golang.org/x/mobile/bind"
