// Package hostd exposes the version built by Cargo to the Wuwei server.
package hostd

import (
	_ "embed"
	"github.com/pelletier/go-toml/v2"
)

//go:embed Cargo.toml
var manifest []byte

var Version = func() string {
	var cargo struct{ Package struct{ Version string } }
	if err := toml.Unmarshal(manifest, &cargo); err != nil {
		panic(err)
	}
	return cargo.Package.Version
}()
