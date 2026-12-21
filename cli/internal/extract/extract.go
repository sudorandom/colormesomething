package extract

import (
	"bytes"
	"compress/gzip"
	"compress/zlib"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"strings"

	coloringv1 "coloring.squirrels.dk/cli/gen/coloring/v1"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

const (
	PNGArtworkKeyword = "squirrel-coloring-v1"
	ztxtB64Prefix     = "ztxtb64:"
	pbgzB64Prefix     = "pbgzb64:"
	pbB64Prefix       = "pbb64:"
)

var (
	pngSignature = []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}
	pb2Magic     = []byte("pb2:")
)

// Options configures metadata extraction.
type Options struct {
	// Raw keeps compact PackedPoints instead of hydrating them into Points.
	Raw bool
}

// Result contains the extracted protobuf artwork, serialized JSON, and byte-size breakdown.
type Result struct {
	Artwork                      *coloringv1.SavedArtwork
	JSON                         []byte
	ChunkType                    string
	Encoding                     string
	TotalByteSize                int
	EmbeddedProtobufByteSize     int
	RasterizedImageByteSize      int
	UncompressedProtobufByteSize int
	Width                        uint32
	Height                       uint32
}

// FromPNG extracts embedded protobuf SavedArtwork metadata from PNG bytes and computes
// the byte-size breakdown between the embedded protobuf chunk and the rest of the rasterized image.
func FromPNG(pngBytes []byte, opts Options) (*Result, error) {
	if !bytes.HasPrefix(pngBytes, pngSignature) {
		return nil, errors.New("input file is not a valid PNG image")
	}

	offset := len(pngSignature)
	var width, height uint32
	var matchedChunkType, matchedEncoding string
	var matchedArtwork *coloringv1.SavedArtwork
	var matchedUncompressedSize int
	var embeddedProtobufByteSize int
	var sawNonProtobufArtworkChunk bool

	for offset+12 <= len(pngBytes) {
		dataLen := int(binary.BigEndian.Uint32(pngBytes[offset : offset+4]))
		chunkTotalLen := 12 + dataLen
		chunkEnd := offset + chunkTotalLen
		if chunkEnd > len(pngBytes) {
			return nil, errors.New("PNG file contains a truncated chunk")
		}

		chunkType := string(pngBytes[offset+4 : offset+8])
		data := pngBytes[offset+8 : offset+8+dataLen]

		switch chunkType {
		case "IHDR":
			if len(data) >= 8 {
				width = binary.BigEndian.Uint32(data[0:4])
				height = binary.BigEndian.Uint32(data[4:8])
			}
		case "zTXt", "tEXt":
			nullIdx := bytes.IndexByte(data, 0)
			if nullIdx >= 0 {
				keyword := string(data[:nullIdx])
				if keyword == PNGArtworkKeyword {
					if chunkType == "zTXt" {
						if nullIdx+1 < len(data) && data[nullIdx+1] == 0 {
							inflated, err := inflateZlib(data[nullIdx+2:])
							if err != nil {
								return nil, fmt.Errorf("failed to decompress embedded zTXt protobuf chunk: %w", err)
							}
							if bytes.HasPrefix(inflated, pb2Magic) {
								pbBytes := inflated[len(pb2Magic):]
								artwork, err := decodeProtobuf(pbBytes, opts.Raw)
								if err != nil {
									return nil, fmt.Errorf("failed to decode embedded protobuf payload: %w", err)
								}
								matchedChunkType = "zTXt"
								matchedEncoding = "ztxt-pb2"
								matchedArtwork = artwork
								matchedUncompressedSize = len(pbBytes)
								embeddedProtobufByteSize += chunkTotalLen
							} else {
								sawNonProtobufArtworkChunk = true
							}
						}
					} else {
						text := string(data[nullIdx+1:])
						artwork, encoding, uncompressedSize, ok, err := decodeTextChunkProtobuf(text, opts.Raw)
						if err != nil {
							return nil, fmt.Errorf("failed to decode embedded tEXt protobuf chunk: %w", err)
						}
						if ok {
							matchedChunkType = "tEXt"
							matchedEncoding = encoding
							matchedArtwork = artwork
							matchedUncompressedSize = uncompressedSize
							embeddedProtobufByteSize += chunkTotalLen
						} else {
							sawNonProtobufArtworkChunk = true
						}
					}
				}
			}
		}

		if chunkType == "IEND" {
			break
		}
		offset = chunkEnd
	}

	if matchedArtwork == nil {
		if sawNonProtobufArtworkChunk {
			return nil, fmt.Errorf("found %q chunk, but it does not contain protobuf metadata (legacy JSON format)", PNGArtworkKeyword)
		}
		return nil, fmt.Errorf("no embedded protobuf metadata (%q) found in PNG", PNGArtworkKeyword)
	}

	jsonBytes, err := protojson.MarshalOptions{
		Multiline: true,
		Indent:    "  ",
	}.Marshal(matchedArtwork)
	if err != nil {
		return nil, fmt.Errorf("failed to serialize artwork to JSON: %w", err)
	}

	totalSize := len(pngBytes)
	rasterizedSize := totalSize - embeddedProtobufByteSize
	if rasterizedSize < 0 {
		rasterizedSize = 0
	}

	return &Result{
		Artwork:                      matchedArtwork,
		JSON:                         jsonBytes,
		ChunkType:                    matchedChunkType,
		Encoding:                     matchedEncoding,
		TotalByteSize:                totalSize,
		EmbeddedProtobufByteSize:     embeddedProtobufByteSize,
		RasterizedImageByteSize:      rasterizedSize,
		UncompressedProtobufByteSize: matchedUncompressedSize,
		Width:                        width,
		Height:                       height,
	}, nil
}

func inflateZlib(compressed []byte) ([]byte, error) {
	r, err := zlib.NewReader(bytes.NewReader(compressed))
	if err != nil {
		return nil, err
	}
	defer r.Close()
	return io.ReadAll(r)
}

func gunzipBytes(compressed []byte) ([]byte, error) {
	r, err := gzip.NewReader(bytes.NewReader(compressed))
	if err != nil {
		return nil, err
	}
	defer r.Close()
	return io.ReadAll(r)
}

func decodeTextChunkProtobuf(text string, raw bool) (*coloringv1.SavedArtwork, string, int, bool, error) {
	switch {
	case strings.HasPrefix(text, ztxtB64Prefix):
		compressed, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(text, ztxtB64Prefix))
		if err != nil {
			return nil, "", 0, false, err
		}
		inflated, err := inflateZlib(compressed)
		if err != nil {
			return nil, "", 0, false, err
		}
		if !bytes.HasPrefix(inflated, pb2Magic) {
			return nil, "", 0, false, nil
		}
		pbBytes := inflated[len(pb2Magic):]
		artwork, err := decodeProtobuf(pbBytes, raw)
		return artwork, "text-ztxtb64-pb2", len(pbBytes), true, err

	case strings.HasPrefix(text, pbgzB64Prefix):
		gzBytes, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(text, pbgzB64Prefix))
		if err != nil {
			return nil, "", 0, false, err
		}
		pbBytes, err := gunzipBytes(gzBytes)
		if err != nil {
			return nil, "", 0, false, err
		}
		artwork, err := decodeProtobuf(pbBytes, raw)
		return artwork, "text-pbgzb64", len(pbBytes), true, err

	case strings.HasPrefix(text, pbB64Prefix):
		pbBytes, err := base64.StdEncoding.DecodeString(strings.TrimPrefix(text, pbB64Prefix))
		if err != nil {
			return nil, "", 0, false, err
		}
		artwork, err := decodeProtobuf(pbBytes, raw)
		return artwork, "text-pbb64", len(pbBytes), true, err

	default:
		return nil, "", 0, false, nil
	}
}

func decodeProtobuf(pbBytes []byte, raw bool) (*coloringv1.SavedArtwork, error) {
	artwork := &coloringv1.SavedArtwork{}
	if err := proto.Unmarshal(pbBytes, artwork); err != nil {
		return nil, err
	}
	if !raw {
		hydrateArtwork(artwork)
	}
	return artwork, nil
}

func hydrateOperations(ops []*coloringv1.DrawingOperation) {
	for _, op := range ops {
		stroke := op.GetStroke()
		if stroke == nil || len(stroke.Points) > 0 || stroke.PackedPoints == nil {
			continue
		}
		stroke.Points = unpackStrokePoints(stroke.PackedPoints)
		stroke.PackedPoints = nil
	}
}

func hydrateArtwork(artwork *coloringv1.SavedArtwork) {
	hydrateOperations(artwork.GetOperations())
	if bs := artwork.GetBaseSheet(); bs != nil {
		hydrateOperations(bs.GetOperations())
	}
}

func unpackStrokePoints(packed *coloringv1.PackedStrokePoints) []*coloringv1.StrokePoint {
	count := int(packed.GetCount())
	if count == 0 {
		count = len(packed.GetDdx())
	}
	if count == 0 {
		return nil
	}

	coordScale := float64(packed.GetCoordScale())
	if coordScale <= 0 {
		coordScale = 16384
	}
	attrScale := float64(packed.GetAttrScale())
	if attrScale <= 0 {
		attrScale = 1000
	}

	ddx := packed.GetDdx()
	ddy := packed.GetDdy()
	dp := packed.GetDp()
	dtilt := packed.GetDtilt()
	dtMs := packed.GetDtMs()
	dtwist := packed.GetDtwist()
	dazimuth := packed.GetDazimuth()

	points := make([]*coloringv1.StrokePoint, 0, count)
	var qx, qy, prevDx, prevDy int32
	var qp, qtilt, qtwist, qazimuth int32

	for i := 0; i < count && i < len(ddx) && i < len(ddy); i++ {
		if i == 0 {
			qx = ddx[0]
			qy = ddy[0]
			prevDx = 0
			prevDy = 0
		} else {
			dx := prevDx + ddx[i]
			dy := prevDy + ddy[i]
			qx += dx
			qy += dy
			prevDx = dx
			prevDy = dy
		}

		var pressure float32
		if i < len(dp) {
			qp += dp[i]
			pressure = float32(float64(qp) / attrScale)
		} else {
			pressure = float32(float64(packed.GetDefaultPressure()) / attrScale)
		}

		var tilt float32
		if i < len(dtilt) {
			qtilt += dtilt[i]
			tilt = float32(float64(qtilt) / attrScale)
		} else {
			tilt = float32(float64(packed.GetDefaultTilt()) / attrScale)
		}

		var dt float32
		if i < len(dtMs) {
			dt = float32(dtMs[i])
		}

		var twist float32
		if i < len(dtwist) {
			qtwist += dtwist[i]
			twist = float32(qtwist)
		} else {
			twist = float32(packed.GetDefaultTwist())
		}

		var azimuth float32
		var azDeg float64
		if i < len(dazimuth) {
			qazimuth += dazimuth[i]
			azDeg = float64(qazimuth)
		} else {
			azDeg = float64(packed.GetDefaultAzimuth())
		}
		if azDeg != 0 {
			if azDeg == 360 {
				azDeg = 0
			}
			azimuth = float32(azDeg * math.Pi / 180.0)
		}

		points = append(points, &coloringv1.StrokePoint{
			X:        float32(float64(qx) / coordScale),
			Y:        float32(float64(qy) / coordScale),
			Pressure: pressure,
			Tilt:     tilt,
			DtMs:     dt,
			Twist:    twist,
			Azimuth:  azimuth,
		})
	}

	return points
}

// FormatBytes formats a byte count into human-readable B / KB / MB.
func FormatBytes(n int) string {
	if n < 1024 {
		return fmt.Sprintf("%d B", n)
	}
	kb := float64(n) / 1024.0
	if kb < 1024.0 {
		return fmt.Sprintf("%.1f KB", kb)
	}
	mb := kb / 1024.0
	return fmt.Sprintf("%.2f MB", mb)
}

func formatIntWithCommas(n int) string {
	s := fmt.Sprintf("%d", n)
	if len(s) <= 3 {
		return s
	}
	var b strings.Builder
	rem := len(s) % 3
	if rem > 0 {
		b.WriteString(s[:rem])
		if len(s) > rem {
			b.WriteByte(',')
		}
	}
	for i := rem; i < len(s); i += 3 {
		b.WriteString(s[i : i+3])
		if i+3 < len(s) {
			b.WriteByte(',')
		}
	}
	return b.String()
}

// FormatSummary formats the console confirmation and byte-size breakdown.
func FormatSummary(res *Result, outputPath string) string {
	total := res.TotalByteSize
	protoPct := 0.0
	imagePct := 0.0
	if total > 0 {
		protoPct = float64(res.EmbeddedProtobufByteSize) / float64(total) * 100.0
		imagePct = float64(res.RasterizedImageByteSize) / float64(total) * 100.0
	}

	return strings.Join([]string{
		fmt.Sprintf("Protobuf data found (%s chunk, %q, %s)", res.ChunkType, PNGArtworkKeyword, res.Encoding),
		fmt.Sprintf("Metadata written to: %s", outputPath),
		"",
		"Size breakdown:",
		fmt.Sprintf("  Embedded protobuf data: %s bytes (%s, %.1f%%)",
			formatIntWithCommas(res.EmbeddedProtobufByteSize), FormatBytes(res.EmbeddedProtobufByteSize), protoPct),
		fmt.Sprintf("  Rasterized image:       %s bytes (%s, %.1f%%)",
			formatIntWithCommas(res.RasterizedImageByteSize), FormatBytes(res.RasterizedImageByteSize), imagePct),
		fmt.Sprintf("  Total file size:        %s bytes (%s, 100.0%%)",
			formatIntWithCommas(total), FormatBytes(total)),
	}, "\n")
}
