package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"coloring.squirrels.dk/cli/internal/extract"
)

func main() {
	var outputPath string

	flag.StringVar(&outputPath, "output", "", "Output JSON file path, or '-' for stdout (default: <input>.json)")
	flag.Usage = func() {
		fmt.Fprintf(os.Stderr, "Usage: %s [options] <input.png> [output.json]\n\n", filepath.Base(os.Args[0]))
		fmt.Fprintln(os.Stderr, "Extract embedded Color Me Something protobuf metadata from a PNG image into JSON.")
		fmt.Fprintln(os.Stderr, "\nOptions:")
		flag.PrintDefaults()
	}

	flag.Parse()
	args := flag.Args()
	if len(args) < 1 {
		fmt.Fprintln(os.Stderr, "Error: missing required <input.png> argument.")
		flag.Usage()
		os.Exit(1)
	}

	inputPath := args[0]
	if outputPath == "" && len(args) >= 2 {
		outputPath = args[1]
	}
	if outputPath == "" {
		ext := filepath.Ext(inputPath)
		stem := strings.TrimSuffix(inputPath, ext)
		outputPath = stem + ".json"
	}

	pngBytes, err := os.ReadFile(inputPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error reading %s: %v\n", inputPath, err)
		os.Exit(1)
	}

	res, err := extract.FromPNG(pngBytes, extract.Options{})
	if err != nil {
		fmt.Fprintf(os.Stderr, "Error: %v\n", err)
		os.Exit(1)
	}

	outBytes := append(res.JSON, '\n')
	if outputPath == "-" {
		if _, err := os.Stdout.Write(outBytes); err != nil {
			fmt.Fprintf(os.Stderr, "Error writing stdout: %v\n", err)
			os.Exit(1)
		}
		fmt.Fprintln(os.Stderr, extract.FormatSummary(res, "stdout"))
		return
	}

	if err := os.WriteFile(outputPath, outBytes, 0o644); err != nil {
		fmt.Fprintf(os.Stderr, "Error writing %s: %v\n", outputPath, err)
		os.Exit(1)
	}

	fmt.Println(extract.FormatSummary(res, outputPath))
}
