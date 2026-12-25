package auxiliary

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/zalando/go-keyring"
)

const (
	modelFile   = "model.enc"
	ignoreRules = "/model.enc\n/.model-*.tmp\n/.gitignore\n"
	maxFileSize = 64 << 10
)

var (
	errLocked    = errors.New("无法解密当前知识库的辅助模型配置，请检查本机凭据或重新配置")
	errKeyring   = errors.New("无法访问本机系统凭据管理器，请检查是否已解锁")
	errVaultPath = errors.New("请检查知识库 .wuwei/auxiliary 目录及文件权限，不能使用符号链接")
)

// The system credential manager holds only a random wrapping key per vault.
func vaultAccount(root string) string {
	return fmt.Sprintf("%s/v1/%x", account, sha256.Sum256([]byte(filepath.Clean(root))))
}

func vaultCipher(root string, create bool) (cipher.AEAD, error) {
	id := vaultAccount(root)
	encoded, err := keyring.Get(service, id)
	if errors.Is(err, keyring.ErrNotFound) {
		if !create {
			return nil, errLocked
		}
		var key [32]byte
		rand.Read(key[:])
		encoded = base64.StdEncoding.EncodeToString(key[:])
		err = keyring.Set(service, id, encoded)
	}
	if err != nil {
		return nil, errKeyring
	}
	key, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(key) != 32 {
		return nil, errLocked
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, errLocked
	}
	return cipher.NewGCMWithRandomNonce(block)
}

// Opening settings should not create any files in the vault. All changes,
// including staging and removal, stay beneath the active vault root.
func openVaultDir(root string, create bool) (*os.Root, error) {
	info, err := os.Lstat(root)
	if err != nil || !info.IsDir() {
		return nil, errVaultPath
	}
	vault, err := os.OpenRoot(root)
	if err != nil {
		return nil, errVaultPath
	}
	defer vault.Close()
	const path = ".wuwei/auxiliary"
	for _, name := range []string{".wuwei", path} {
		if create {
			if err := vault.Mkdir(name, 0700); err != nil && !errors.Is(err, os.ErrExist) {
				return nil, errVaultPath
			}
		}
		info, err := vault.Lstat(name)
		if !create && errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		if err != nil || !info.IsDir() {
			return nil, errVaultPath
		}
	}
	dir, err := vault.OpenRoot(path)
	if err != nil {
		return nil, errVaultPath
	}
	file, err := dir.Lstat(modelFile)
	if !errors.Is(err, os.ErrNotExist) && (err != nil || !file.Mode().IsRegular() || file.Size() > maxFileSize) {
		dir.Close()
		return nil, errVaultPath
	}
	return dir, nil
}

func readCredential(root string) (credential, error) {
	dir, err := openVaultDir(root, false)
	if err != nil || dir == nil {
		return credential{}, err
	}
	defer dir.Close()
	data, err := dir.ReadFile(modelFile)
	if errors.Is(err, os.ErrNotExist) {
		return credential{}, nil
	}
	if err != nil {
		return credential{}, errVaultPath
	}
	box, err := vaultCipher(root, false)
	if err != nil {
		return credential{}, err
	}
	raw, err := box.Open(nil, nil, data, []byte(vaultAccount(root)))
	var c credential
	if err != nil || json.Unmarshal(raw, &c) != nil || c.Key == "" {
		return credential{}, errLocked
	}
	return c, nil
}

func writeNewFile(dir *os.Root, name string, data []byte) error {
	f, err := dir.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	err = errors.Join(err, f.Close())
	if err != nil {
		dir.Remove(name)
	}
	return err
}

func ensureIgnored(dir *os.Root) error {
	err := writeNewFile(dir, ".gitignore", []byte(ignoreRules))
	if !errors.Is(err, os.ErrExist) {
		return err
	}
	info, err := dir.Lstat(".gitignore")
	if err != nil || !info.Mode().IsRegular() || info.Size() > 4096 {
		return errVaultPath
	}
	content, err := dir.ReadFile(".gitignore")
	if err != nil || string(content) != ignoreRules {
		return errors.New("辅助模型目录已有不同的 .gitignore，请检查后再保存")
	}
	return nil
}

func storeCredential(root string, c credential) (ModelSettings, error) {
	dir, err := openVaultDir(root, true)
	if err != nil {
		return ModelSettings{}, err
	}
	defer dir.Close()
	if err := ensureIgnored(dir); err != nil {
		return ModelSettings{}, err
	}
	box, err := vaultCipher(root, true)
	if err != nil {
		return ModelSettings{}, err
	}
	raw, err := json.Marshal(c)
	if err != nil || len(raw)+box.Overhead() > maxFileSize {
		return ModelSettings{}, errors.New("辅助模型配置过长")
	}
	sealed := box.Seal(nil, nil, raw, []byte(vaultAccount(root)))
	tmp := ".model-" + rand.Text() + ".tmp"
	if err := writeNewFile(dir, tmp, sealed); err != nil {
		return ModelSettings{}, errVaultPath
	}
	defer dir.Remove(tmp)
	if err := dir.Rename(tmp, modelFile); err != nil {
		return ModelSettings{}, errVaultPath
	}
	return c.settings(), nil
}

func removeCredential(root string) error {
	dir, err := openVaultDir(root, false)
	if err != nil {
		return err
	}
	if dir != nil {
		defer dir.Close()
		if err := dir.Remove(modelFile); err != nil && !errors.Is(err, os.ErrNotExist) {
			return errVaultPath
		}
	}
	if err := keyring.Delete(service, vaultAccount(root)); err != nil && !errors.Is(err, keyring.ErrNotFound) {
		return errKeyring
	}
	return nil
}
