// KlipHvad for Windows: a tiny local server that hosts the app UI and acts as
// the "native bridge" (folder picking, file listing, media streaming, saving).
package main

import (
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

//go:embed www
var www embed.FS

const port = "47810"

var lastPing atomic.Int64

var (
	cfgPath string
	cfg     = map[string]string{}
	cfgMu   sync.Mutex
	outs    = map[int]*os.File{}
	outPath = map[int]string{}
	outsMu  sync.Mutex
	nextOut = 1
)

func home() string { h, _ := os.UserHomeDir(); return h }
func outDir() string {
	d := filepath.Join(home(), "Videos", "KlipHvad")
	os.MkdirAll(d, 0755)
	return d
}

func loadCfg() {
	dir, _ := os.UserConfigDir()
	os.MkdirAll(filepath.Join(dir, "KlipHvad"), 0755)
	cfgPath = filepath.Join(dir, "KlipHvad", "config.json")
	if b, err := os.ReadFile(cfgPath); err == nil {
		json.Unmarshal(b, &cfg)
	}
}
func saveCfg() {
	b, _ := json.MarshalIndent(cfg, "", "  ")
	os.WriteFile(cfgPath, b, 0644)
}

func kaynakDir() string {
	d := filepath.Join(outDir(), "Kaynak")
	os.MkdirAll(d, 0755)
	return d
}

func pickFile() string {
	ps := `Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.OpenFileDialog; $f.Title = 'Instagram arsivi (zip)'; $f.Filter = 'Zip (*.zip)|*.zip|Tum dosyalar (*.*)|*.*'; $w = New-Object System.Windows.Forms.Form; $w.TopMost = $true; if ($f.ShowDialog($w) -eq 'OK') { [Console]::OutputEncoding = [Text.Encoding]::UTF8; Write-Output $f.FileName }`
	out, err := hide(exec.Command("powershell", "-NoProfile", "-STA", "-Command", ps)).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func pickFolder(title string) string {
	ps := `Add-Type -AssemblyName System.Windows.Forms; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = '` + title + `'; $f.ShowNewFolderButton = $true; $w = New-Object System.Windows.Forms.Form; $w.TopMost = $true; if ($f.ShowDialog($w) -eq 'OK') { [Console]::OutputEncoding = [Text.Encoding]::UTF8; Write-Output $f.SelectedPath }`
	out, err := hide(exec.Command("powershell", "-NoProfile", "-STA", "-Command", ps)).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

var videoExt = map[string]string{".mp4": "video/mp4", ".mov": "video/quicktime", ".m4v": "video/mp4", ".webm": "video/webm", ".mkv": "video/x-matroska"}
var audioExt = map[string]string{".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav", ".ogg": "audio/ogg", ".flac": "audio/flac"}

type entry struct {
	URI   string `json:"uri"`
	Name  string `json:"name"`
	Mime  string `json:"mime"`
	Size  int64  `json:"size"`
	Mtime int64  `json:"mtime"`
}

func list(root string, exts map[string]string) []entry {
	res := []entry{}
	if root == "" {
		return res
	}
	base := strings.Count(filepath.Clean(root), string(os.PathSeparator))
	filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if strings.Count(filepath.Clean(p), string(os.PathSeparator))-base > 2 || (p != root && filepath.Clean(p) == outDir()) {
				return filepath.SkipDir
			}
			return nil
		}
		m, ok := exts[strings.ToLower(filepath.Ext(p))]
		if !ok {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return nil
		}
		rel, _ := filepath.Rel(root, p)
		res = append(res, entry{URI: p, Name: filepath.ToSlash(rel), Mime: m, Size: info.Size(), Mtime: info.ModTime().UnixMilli()})
		return nil
	})
	return res
}

func headers(w http.ResponseWriter) {
	h := w.Header()
	h.Set("Cross-Origin-Opener-Policy", "same-origin")
	h.Set("Cross-Origin-Embedder-Policy", "credentialless")
	h.Set("Cross-Origin-Resource-Policy", "cross-origin")
	h.Set("Cache-Control", "no-cache")
}

func jsonOut(w http.ResponseWriter, v interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	json.NewEncoder(w).Encode(v)
}

func api(w http.ResponseWriter, r *http.Request) {
	headers(w)
	q := r.URL.Query()
	switch strings.TrimPrefix(r.URL.Path, "/api/") {
	case "getFolder":
		cfgMu.Lock(); defer cfgMu.Unlock(); jsonOut(w, cfg["folder"])
	case "getMusic":
		cfgMu.Lock(); defer cfgMu.Unlock(); jsonOut(w, cfg["music"])
	case "clearMusic":
		cfgMu.Lock(); delete(cfg, "music"); saveCfg(); cfgMu.Unlock(); jsonOut(w, true)
	case "pickFolder":
		which := q.Get("which")
		title := "KlipHvad: Reels klasorunu sec"
		if which == "music" {
			title = "KlipHvad: Muzik klasorunu sec"
		}
		p := pickFolder(title)
		key := "folder"
		if which == "music" {
			key = "music"
		}
		if p != "" {
			cfgMu.Lock(); cfg[key] = p; saveCfg(); cfgMu.Unlock()
			jsonOut(w, map[string]string{"key": key, "uri": p})
		} else {
			jsonOut(w, map[string]string{})
		}
	case "list":
		cfgMu.Lock()
		f := cfg["folder"]; exts := videoExt
		if q.Get("which") == "music" {
			f = cfg["music"]; exts = audioExt
		}
		cfgMu.Unlock()
		res := list(f, exts)
		if q.Get("which") != "music" {
			for _, e := range list(kaynakDir(), exts) {
				e.Name = "Kaynak/" + e.Name
				res = append(res, e)
			}
		}
		jsonOut(w, res)
	case "pickFile":
		jsonOut(w, pickFile())
	case "openOutput":
		name := filepath.Base(q.Get("name"))
		dir := outDir()
		if q.Get("sub") == "kaynak" {
			dir = kaynakDir()
		}
		p := filepath.Join(dir, name)
		if _, err := os.Stat(p); err == nil {
			p = filepath.Join(dir, strings.TrimSuffix(name, filepath.Ext(name))+"_"+strconv.FormatInt(time.Now().UnixNano()%100000, 10)+filepath.Ext(name))
		}
		f, err := os.Create(p)
		if err != nil {
			jsonOut(w, -1); return
		}
		outsMu.Lock(); id := nextOut; nextOut++; outs[id] = f; outPath[id] = p; outsMu.Unlock()
		jsonOut(w, id)
	case "write":
		id, _ := strconv.Atoi(q.Get("id"))
		pos, _ := strconv.ParseInt(q.Get("pos"), 10, 64)
		outsMu.Lock(); f := outs[id]; outsMu.Unlock()
		if f == nil {
			jsonOut(w, false); return
		}
		b, err := io.ReadAll(r.Body)
		if err == nil {
			_, err = f.WriteAt(b, pos)
		}
		jsonOut(w, err == nil)
	case "closeOutput":
		id, _ := strconv.Atoi(q.Get("id"))
		outsMu.Lock(); f := outs[id]; p := outPath[id]; delete(outs, id); delete(outPath, id); outsMu.Unlock()
		if f == nil {
			jsonOut(w, ""); return
		}
		f.Close()
		if q.Get("keep") != "true" {
			os.Remove(p); jsonOut(w, ""); return
		}
		jsonOut(w, p)
	case "deleteVideo":
		p := q.Get("u")
		if strings.HasPrefix(filepath.Clean(p), outDir()) && !strings.HasPrefix(filepath.Clean(p), kaynakDir()) {
			os.Remove(p)
		}
		jsonOut(w, true)
	case "open":
		hide(exec.Command("cmd", "/c", "start", "", q.Get("u"))).Start(); jsonOut(w, true)
	case "share":
		exec.Command("explorer", "/select,", q.Get("u")).Start(); jsonOut(w, true)
	case "openGallery":
		exec.Command("explorer", outDir()).Start(); jsonOut(w, true)
	case "ping":
		lastPing.Store(time.Now().Unix()); jsonOut(w, true)
	case "memMB":
		jsonOut(w, memMB())
	case "outDir":
		jsonOut(w, outDir())
	default:
		http.NotFound(w, r)
	}
}

func media(w http.ResponseWriter, r *http.Request) {
	headers(w)
	p := r.URL.Query().Get("u")
	f, err := os.Open(p)
	if err != nil {
		http.NotFound(w, r); return
	}
	defer f.Close()
	st, _ := f.Stat()
	ct := videoExt[strings.ToLower(filepath.Ext(p))]
	if ct == "" {
		ct = audioExt[strings.ToLower(filepath.Ext(p))]
	}
	w.Header().Set("Content-Type", ct)
	http.ServeContent(w, r, "", st.ModTime(), f)
}

func openWindow() {
	url := "http://127.0.0.1:" + port + "/index.html"
	pf := []string{os.Getenv("ProgramFiles(x86)"), os.Getenv("ProgramFiles"), os.Getenv("LOCALAPPDATA")}
	cands := []string{}
	for _, b := range pf {
		if b == "" {
			continue
		}
		cands = append(cands, filepath.Join(b, "Microsoft", "Edge", "Application", "msedge.exe"), filepath.Join(b, "Google", "Chrome", "Application", "chrome.exe"))
	}
	for _, c := range cands {
		if _, err := os.Stat(c); err == nil {
			exec.Command(c, "--app="+url, "--window-size=520,940", "--autoplay-policy=no-user-gesture-required").Start()
			return
		}
	}
	exec.Command("cmd", "/c", "start", "", url).Start()
}

func main() {
	// already running? just open another window
	if c, err := net.DialTimeout("tcp", "127.0.0.1:"+port, 300*time.Millisecond); err == nil {
		c.Close(); openWindow(); return
	}
	loadCfg()
	sub, _ := fs.Sub(www, "www")
	files := http.FileServer(http.FS(sub))
	mux := http.NewServeMux()
	mux.HandleFunc("/api/", api)
	mux.HandleFunc("/media", media)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		headers(w)
		if strings.HasSuffix(r.URL.Path, ".mjs") || strings.HasSuffix(r.URL.Path, ".js") {
			w.Header().Set("Content-Type", "application/javascript")
		}
		if strings.HasSuffix(r.URL.Path, ".wasm") {
			w.Header().Set("Content-Type", "application/wasm")
		}
		files.ServeHTTP(w, r)
	})
	ln, err := net.Listen("tcp", "127.0.0.1:"+port)
	if err != nil {
		fmt.Println(err); return
	}
	go func() { time.Sleep(200 * time.Millisecond); openWindow() }()
	lastPing.Store(time.Now().Unix() + 120)
	go func() { // quit when no window has pinged for 3 minutes
		for range time.Tick(30 * time.Second) {
			outsMu.Lock(); busy := len(outs) > 0; outsMu.Unlock()
			if !busy && time.Now().Unix()-lastPing.Load() > 180 {
				os.Exit(0)
			}
		}
	}()
	http.Serve(ln, mux)
}
