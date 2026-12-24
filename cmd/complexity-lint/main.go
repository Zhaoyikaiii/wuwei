// Command complexity-lint emits non-blocking advisory warnings for oversized Go
// files, overly long functions, and high cyclomatic complexity.
package main

import (
	"flag"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

type config struct {
	maxFileLines int
	maxFuncLines int
	maxCyclo     int
	github       bool
}

type warning struct {
	file string
	line int
	kind string
	msg  string
}

func main() {
	var cfg config
	flag.IntVar(&cfg.maxFileLines, "max-file", 600, "advisory threshold for lines per Go file")
	flag.IntVar(&cfg.maxFuncLines, "max-func", 100, "advisory threshold for lines per Go function")
	flag.IntVar(&cfg.maxCyclo, "max-cyclo", 18, "advisory threshold for cyclomatic complexity per Go function")
	flag.BoolVar(&cfg.github, "github", false, "emit GitHub Actions ::warning annotations")
	flag.Parse()

	targets := flag.Args()
	if len(targets) == 0 {
		targets = []string{"./cmd/...", "./internal/..."}
	}

	files, err := collectGoFiles(targets)
	if err != nil {
		fmt.Fprintf(os.Stderr, "complexity-lint: %v\n", err)
		os.Exit(1)
	}

	var all []warning
	for _, f := range files {
		ws, err := inspectFile(f, cfg)
		if err != nil {
			fmt.Fprintf(os.Stderr, "complexity-lint: parse %s: %v\n", f, err)
			continue
		}
		all = append(all, ws...)
	}

	sort.Slice(all, func(i, j int) bool {
		if all[i].file != all[j].file {
			return all[i].file < all[j].file
		}
		if all[i].line != all[j].line {
			return all[i].line < all[j].line
		}
		return all[i].kind < all[j].kind
	})

	if cfg.github {
		for _, w := range all {
			fmt.Printf("::warning file=%s,line=%d,title=Go %s advisory::%s\n", filepath.ToSlash(w.file), w.line, w.kind, w.msg)
		}
		return
	}

	if len(all) == 0 {
		fmt.Println("go-complexity-lint: no Go functions or files exceed advisory thresholds.")
		return
	}

	fmt.Printf("go-complexity-lint (advisory, non-blocking): %d warning(s):\n", len(all))
	for _, w := range all {
		fmt.Printf("  WARN  %s:%d: [%s] %s\n", filepath.ToSlash(w.file), w.line, w.kind, w.msg)
	}
}

func collectGoFiles(targets []string) ([]string, error) {
	seen := map[string]bool{}
	var out []string
	add := func(path string) {
		clean := filepath.Clean(path)
		if !shouldCheckFile(clean) || seen[clean] {
			return
		}
		seen[clean] = true
		out = append(out, clean)
	}

	for _, target := range targets {
		if err := collectTarget(target, add); err != nil {
			return nil, err
		}
	}

	sort.Strings(out)
	return out, nil
}

func collectTarget(target string, add func(string)) error {
	recursive := strings.HasSuffix(target, "/...") || strings.HasSuffix(target, `\...`) || target == "..."
	base := strings.TrimSuffix(strings.TrimSuffix(target, "/..."), `\...`)
	if base == "" || base == "..." {
		base = "."
	}
	info, err := os.Stat(base)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if !info.IsDir() {
		add(base)
		return nil
	}
	if !recursive {
		return collectShallowDir(base, add)
	}
	return collectRecursiveDir(base, add)
}

func collectShallowDir(dir string, add func(string)) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if !e.IsDir() {
			add(filepath.Join(dir, e.Name()))
		}
	}
	return nil
}

func collectRecursiveDir(root string, add func(string)) error {
	return filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() && isSkippedDir(d.Name()) {
			return filepath.SkipDir
		}
		if !d.IsDir() {
			add(p)
		}
		return nil
	})
}

func isSkippedDir(name string) bool {
	switch name {
	case ".git", "vendor", "node_modules", "testdata", "hostpb":
		return true
	default:
		return false
	}
}

func shouldCheckFile(path string) bool {
	slash := filepath.ToSlash(path)
	if !strings.HasSuffix(slash, ".go") {
		return false
	}
	base := filepath.Base(slash)
	if strings.HasSuffix(base, "_test.go") || strings.HasSuffix(base, ".pb.go") {
		return false
	}
	if strings.Contains(slash, "/hostpb/") || strings.Contains(slash, "/testdata/") {
		return false
	}
	return true
}

func isGenerated(file *ast.File) bool {
	for _, cg := range file.Comments {
		for _, c := range cg.List {
			if strings.Contains(c.Text, "Code generated") && strings.Contains(c.Text, "DO NOT EDIT.") {
				return true
			}
		}
	}
	return false
}

func inspectFile(path string, cfg config) ([]warning, error) {
	src, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return inspectSource(path, src, cfg)
}

func inspectSource(path string, src []byte, cfg config) ([]warning, error) {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, path, src, parser.ParseComments)
	if err != nil {
		return nil, err
	}
	if isGenerated(file) {
		return nil, nil
	}

	var out []warning
	totalLines := countLines(src)
	if cfg.maxFileLines > 0 && totalLines > cfg.maxFileLines {
		out = append(out, warning{
			file: path,
			line: 1,
			kind: "file-size",
			msg:  fmt.Sprintf("file has %d lines (> %d) — consider splitting by responsibility", totalLines, cfg.maxFileLines),
		})
	}

	for _, decl := range file.Decls {
		fn, ok := decl.(*ast.FuncDecl)
		if !ok || fn.Body == nil {
			continue
		}
		name := funcDisplayName(fn)
		start := fset.Position(fn.Pos()).Line
		end := fset.Position(fn.End()).Line
		fnLines := end - start + 1

		if cfg.maxFuncLines > 0 && fnLines > cfg.maxFuncLines {
			out = append(out, warning{
				file: path,
				line: start,
				kind: "func-length",
				msg:  fmt.Sprintf("%s is %d lines (> %d) — consider extracting helpers", name, fnLines, cfg.maxFuncLines),
			})
		}

		cyclo := cyclomaticComplexity(fn.Body)
		if cfg.maxCyclo > 0 && cyclo > cfg.maxCyclo {
			out = append(out, warning{
				file: path,
				line: start,
				kind: "complexity",
				msg:  fmt.Sprintf("%s has cyclomatic complexity %d (> %d) — consider simplifying branches", name, cyclo, cfg.maxCyclo),
			})
		}
	}

	return out, nil
}

func countLines(src []byte) int {
	if len(src) == 0 {
		return 0
	}
	s := strings.TrimSuffix(strings.ReplaceAll(string(src), "\r\n", "\n"), "\n")
	if s == "" {
		return 0
	}
	return strings.Count(s, "\n") + 1
}

func funcDisplayName(fn *ast.FuncDecl) string {
	if fn.Recv == nil || len(fn.Recv.List) == 0 {
		return fn.Name.Name
	}
	recv := exprName(fn.Recv.List[0].Type)
	if recv == "" {
		return fn.Name.Name
	}
	return fmt.Sprintf("(%s).%s", recv, fn.Name.Name)
}

func exprName(expr ast.Expr) string {
	switch e := expr.(type) {
	case *ast.Ident:
		return e.Name
	case *ast.StarExpr:
		return "*" + exprName(e.X)
	case *ast.IndexExpr:
		return exprName(e.X)
	case *ast.IndexListExpr:
		return exprName(e.X)
	default:
		return ""
	}
}

func cyclomaticComplexity(body *ast.BlockStmt) int {
	cyclo := 1
	ast.Inspect(body, func(n ast.Node) bool {
		switch node := n.(type) {
		case *ast.IfStmt, *ast.ForStmt, *ast.RangeStmt:
			cyclo++
		case *ast.CaseClause:
			if node.List != nil {
				cyclo++
			}
		case *ast.CommClause:
			if node.Comm != nil {
				cyclo++
			}
		case *ast.BinaryExpr:
			if node.Op == token.LAND || node.Op == token.LOR {
				cyclo++
			}
		}
		return true
	})
	return cyclo
}
