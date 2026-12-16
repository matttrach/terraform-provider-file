package file_client

import (
	"compress/gzip"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// The default FileClient, using the os package.
type OsFileClient struct{}

var _ FileClient = &OsFileClient{} // make sure the OsFileClient implements the FileClient

func (c *OsFileClient) Create(directory string, name string, data string, permissions string) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("panic during file creation: %v", r)
		}
	}()

	path := filepath.Join(directory, name)
	modeInt, err := strconv.ParseUint(permissions, 8, 32)
	if err != nil {
		return err
	}
	return writeFile(path, os.O_CREATE, data, os.FileMode(modeInt))
}

func (c *OsFileClient) Read(directory string, name string) (rMode string, rContents string, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("panic during file read: %v", r)
		}
	}()

	path := filepath.Join(directory, name)
	info, err := os.Stat(path)
	if err != nil && os.IsNotExist(err) {
		return "", "", fmt.Errorf("file not found")
	}
	if err != nil {
		return "", "", err
	}
	mode := fmt.Sprintf("%#o", info.Mode().Perm())
	f, err := os.Open(path)
	if err != nil {
		return "", "", err
	}
	defer f.Close()
	var builder strings.Builder
	builder.Grow(int(info.Size()))
	if _, err = io.Copy(&builder, f); err != nil {
		return "", "", err
	}
	return mode, builder.String(), nil
}

func (c *OsFileClient) Update(currentDirectory string, currentName string, newDirectory string, newName string, data string, permissions string) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("panic during file update: %v", r)
		}
	}()

	// Parse the mode before touching the filesystem so a bad value changes nothing.
	modeInt, err := strconv.ParseUint(permissions, 8, 32)
	if err != nil {
		return err
	}
	mode := os.FileMode(modeInt)

	currentPath := filepath.Join(currentDirectory, currentName)
	newPath := filepath.Join(newDirectory, newName)
	if currentPath == newPath {
		// Recreate the file if it was removed outside of Terraform.
		return writeFile(currentPath, os.O_CREATE, data, mode)
	}
	// Check the destination before changing anything, so a move into a missing directory (or a
	// path that isn't a directory) fails with the file untouched.
	if err = checkDirectory(filepath.Dir(newPath)); err != nil {
		return err
	}
	// os.Rename refuses to replace a directory, so reject one now rather than rewriting the file
	// and then failing the move. A symbolic link at newPath is replaced, like any other file.
	// Any error other than a missing destination (such as a directory without search
	// permission) would also fail the rename, so it is returned before anything changes.
	info, statErr := os.Lstat(newPath)
	if statErr != nil && !os.IsNotExist(statErr) {
		return fmt.Errorf("checking the destination: %w", statErr)
	}
	if statErr == nil && info.IsDir() {
		return fmt.Errorf("checking the destination: %s is a directory", newPath)
	}
	// Rewrite the file before moving it: if the rewrite fails, the file is still at the path in
	// state, so the next plan finds it and corrects it, rather than losing track of a moved file.
	// If the rename itself fails, the file is rewritten but still at the path in state: the next
	// refresh reads its new contents and mode, and the next apply only has to move it.
	if err = writeFile(currentPath, 0, data, mode); err != nil {
		return err
	}
	return os.Rename(currentPath, newPath)
}

// checkDirectory returns an error unless path is an existing directory.
func checkDirectory(path string) error {
	info, err := os.Stat(path)
	if err != nil {
		return fmt.Errorf("checking the destination directory: %w", err)
	}
	if !info.IsDir() {
		return fmt.Errorf("checking the destination directory: %s is not a directory", path)
	}
	return nil
}

// writeFile writes data to the file at path with exactly the given permissions.
// flags are added to os.O_WRONLY, such as os.O_CREATE to create a missing file.
//
// The file is rewritten in place, rather than replaced by a renamed temporary file, so that its
// inode, owner, group, hard links and symbolic links are kept. The mode is set before the contents
// change, so a refused chmod leaves the file as it was.
func writeFile(path string, flags int, data string, mode os.FileMode) (err error) {
	f, err := os.OpenFile(path, os.O_WRONLY|flags, mode)
	if err != nil {
		return err
	}
	defer func() {
		// Close reports write errors that were deferred by the filesystem, such as on NFS.
		err = errors.Join(err, f.Close())
	}()
	// OpenFile filters the mode through the umask and ignores it for an existing file,
	// so set it explicitly to get exactly the configured permissions.
	if err = applyMode(f, mode); err != nil {
		return err
	}
	// Truncate like O_TRUNC, which only applies to regular files.
	if info, statErr := f.Stat(); statErr == nil && info.Mode().IsRegular() {
		err = f.Truncate(0)
	}
	if err == nil {
		_, err = io.WriteString(f, data)
	}
	return err
}

// applyMode sets the file's permissions to mode, unless it already has them.
// Skipping the no-op chmod keeps writes working where chmod is refused, such as a
// group-writable file owned by another user or a filesystem without permissions.
func applyMode(f *os.File, mode os.FileMode) error {
	if info, err := f.Stat(); err == nil && info.Mode().Perm() == mode.Perm() {
		return nil
	}
	return f.Chmod(mode)
}

func (c *OsFileClient) Delete(directory string, name string) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("panic during file deletion: %v", r)
		}
	}()

	path := filepath.Join(directory, name)
	return os.RemoveAll(path)
}

func (c *OsFileClient) Compress(directory string, name string, outputName string) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("panic during file compression: %v", r)
		}
	}()

	inFilePath := filepath.Join(directory, name)
	inFile, err := os.Open(inFilePath)
	if err != nil {
		return err
	}
	defer inFile.Close()

	// Create a tmp file to hold compressed data during conversion
	outFilePath := filepath.Join(directory, outputName)
	outFile, err := os.Create(outFilePath)
	if err != nil {
		return err
	}
	defer outFile.Close()

	// copy inFile to gzip writer, which writes to outFile
	// use the best compression ratio possible
	gzipWriter, err := gzip.NewWriterLevel(outFile, gzip.BestCompression)
	if err != nil {
		return err
	}
	_, err = io.Copy(gzipWriter, inFile)
	if err != nil {
		return err
	}

	return gzipWriter.Close()
}

// base64 encodes a file.
func (c *OsFileClient) Encode(directory string, name string, outputName string) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("panic during file encoding: %v", r)
		}
	}()

	inFilePath := filepath.Join(directory, name)
	inFile, err := os.Open(inFilePath)
	if err != nil {
		return err
	}
	defer inFile.Close()

	// Create a tmp file to hold encoded data during conversion
	outFilePath := filepath.Join(directory, outputName)
	outFile, err := os.Create(outFilePath)
	if err != nil {
		return err
	}
	defer outFile.Close()

	// Copy writes to the base64Encoder, which writes to the outFile
	base64Encoder := base64.NewEncoder(base64.StdEncoding, outFile)
	_, err = io.Copy(base64Encoder, inFile)
	if err != nil {
		return err
	}

	return base64Encoder.Close()
}

// get the sha256 hash of the file, formatted as hex.
func (c *OsFileClient) Hash(directory string, name string) (hashStr string, err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("panic during file hashing: %v", r)
		}
	}()

	filePath := filepath.Join(directory, name)
	file, err := os.Open(filePath)
	if err != nil {
		return "", err
	}
	defer file.Close()

	hasher := sha256.New()
	_, err = io.Copy(hasher, file)
	if err != nil {
		return "", err
	}
	contentsHash := hasher.Sum(nil)
	hexContents := hex.EncodeToString(contentsHash)
	return hexContents, nil
}

func (c *OsFileClient) Copy(currentPath string, newPath string) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("panic during file copy: %v", r)
		}
	}()

	srcFile, err := os.Open(currentPath)
	if err != nil {
		return err
	}
	defer srcFile.Close()

	destFile, err := os.Create(newPath)
	if err != nil {
		return err
	}
	defer destFile.Close()

	_, err = io.Copy(destFile, srcFile)
	if err != nil {
		return err
	}

	return nil
}
