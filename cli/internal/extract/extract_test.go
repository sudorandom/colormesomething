package extract

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testdataPath(name string) string {
	return filepath.Join("..", "..", "..", "testdata", name)
}

func TestFromPNG_ZtxtProtobuf(t *testing.T) {
	pngBytes, err := os.ReadFile(testdataPath("stress-obsessive-fills-500.png"))
	if err != nil {
		t.Fatalf("read testdata PNG: %v", err)
	}

	res, err := FromPNG(pngBytes, Options{})
	if err != nil {
		t.Fatalf("FromPNG failed: %v", err)
	}

	if res.ChunkType != "zTXt" {
		t.Errorf("expected ChunkType zTXt, got %q", res.ChunkType)
	}
	if res.Encoding != "ztxt-pb2" {
		t.Errorf("expected Encoding ztxt-pb2, got %q", res.Encoding)
	}
	if res.TotalByteSize != len(pngBytes) {
		t.Errorf("expected TotalByteSize %d, got %d", len(pngBytes), res.TotalByteSize)
	}
	if res.EmbeddedProtobufByteSize <= 0 || res.RasterizedImageByteSize <= 0 {
		t.Errorf("expected positive byte sizes, got proto=%d raster=%d", res.EmbeddedProtobufByteSize, res.RasterizedImageByteSize)
	}
	if res.EmbeddedProtobufByteSize+res.RasterizedImageByteSize != res.TotalByteSize {
		t.Errorf("byte sizes do not sum to total: %d + %d != %d",
			res.EmbeddedProtobufByteSize, res.RasterizedImageByteSize, res.TotalByteSize)
	}

	var parsed map[string]any
	if err := json.Unmarshal(res.JSON, &parsed); err != nil {
		t.Fatalf("invalid JSON output: %v", err)
	}
	if parsed["id"] == "" {
		t.Errorf("expected non-empty artwork id in JSON")
	}

	summary := FormatSummary(res, "/tmp/out.json")
	for _, want := range []string{"Protobuf data found", "Embedded protobuf data:", "Rasterized image:", "Total file size:"} {
		if !strings.Contains(summary, want) {
			t.Errorf("summary missing %q:\n%s", want, summary)
		}
	}
}

func TestFromPNG_LegacyTextProtobuf(t *testing.T) {
	pngBytes, err := os.ReadFile(testdataPath("stress-legacy-text-chunk-1000-strokes.png"))
	if err != nil {
		t.Fatalf("read testdata PNG: %v", err)
	}

	res, err := FromPNG(pngBytes, Options{})
	if err != nil {
		t.Fatalf("FromPNG failed: %v", err)
	}

	if res.ChunkType != "tEXt" {
		t.Errorf("expected ChunkType tEXt, got %q", res.ChunkType)
	}
	if res.EmbeddedProtobufByteSize+res.RasterizedImageByteSize != res.TotalByteSize {
		t.Errorf("byte sizes do not sum to total")
	}
}

func TestFromPNG_NonPNG(t *testing.T) {
	_, err := FromPNG([]byte{1, 2, 3, 4}, Options{})
	if err == nil || !strings.Contains(err.Error(), "not a valid PNG") {
		t.Errorf("expected invalid PNG error, got %v", err)
	}
}
