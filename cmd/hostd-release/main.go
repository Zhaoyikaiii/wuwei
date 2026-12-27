// Command hostd-release signs a directory of locally built hostd binaries.
// Keep the private key on the build machine, outside the release directory.
package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"

	"wuwei.local/app/hostd"
)

func run() error {
	initKey := flag.Bool("init", false, "create a private signing key and its .pub file")
	keyFile := flag.String("key", "", "path to the private key on the build machine")
	dir := flag.String("dir", "", "release directory containing platform binaries")
	version := flag.String("version", hostd.Version, "hostd version to sign")
	flag.Parse()
	if *keyFile == "" {
		return errors.New("provide -key")
	}
	if *initKey {
		pub, priv, err := ed25519.GenerateKey(nil)
		if err != nil {
			return err
		}
		if err = writeNew(*keyFile, priv.Seed()); err != nil {
			return err
		}
		return writeNew(*keyFile+".pub", pub)
	}
	if *dir == "" {
		return errors.New("provide -dir")
	}
	raw, err := os.ReadFile(*keyFile)
	if err != nil {
		return err
	}
	seed, err := base64.StdEncoding.DecodeString(strings.TrimSpace(string(raw)))
	if err != nil || len(seed) != ed25519.SeedSize {
		return errors.New("invalid signing key")
	}
	key := ed25519.NewKeyFromSeed(seed)
	count := 0
	for _, p := range [][2]string{{"linux", "x86_64"}, {"linux", "aarch64"}, {"macos", "aarch64"}, {"macos", "x86_64"}, {"windows", "x86_64"}} {
		path := filepath.Join(*dir, hostd.Binary(p[0], p[1]))
		fi, err := os.Lstat(path)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil || !fi.Mode().IsRegular() {
			return fmt.Errorf("expected a regular file at %s", path)
		}
		r, err := hostd.SignBinary(path, *version, key)
		if err != nil {
			return err
		}
		data, err := json.MarshalIndent(r, "", "  ")
		if err != nil {
			return err
		}
		if err = os.WriteFile(path+".json", append(data, '\n'), 0600); err != nil {
			return err
		}
		fmt.Println(r.Version, r.File, r.SHA256)
		count++
	}
	if count == 0 {
		return errors.New("no hostd binaries found")
	}
	return nil
}

func writeNew(path string, b []byte) error {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintln(f, base64.StdEncoding.EncodeToString(b))
	if e := f.Close(); err == nil {
		err = e
	}
	return err
}

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}
