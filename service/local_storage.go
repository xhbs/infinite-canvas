package service

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/google/uuid"
	"github.com/tigerowo/infinite-canvas/config"
	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
)

// 本机目录只来自服务端配置，文件名只使用服务端生成的 UUID，不采用上传文件名或用户路径。
func validateLocalObjectKey(key string) error {
	id, err := uuid.Parse(key)
	if err != nil || id.String() != key {
		return errors.New("本机存储对象路径无效")
	}
	return nil
}

func openLocalStorageRoot(create bool) (*os.Root, error) {
	directory := strings.TrimSpace(config.Cfg.LocalStorageDir)
	if directory == "" {
		directory = "data/storages/assets"
	}
	absolute, err := filepath.Abs(directory)
	if err != nil {
		return nil, err
	}
	volumeRoot := filepath.VolumeName(absolute) + string(filepath.Separator)
	root, err := os.OpenRoot(volumeRoot)
	if err != nil {
		return nil, err
	}
	// 从卷根逐层打开并持有目录句柄，拒绝存储目录及其祖先的符号链接/Windows junction。
	// Root 将后续操作约束在句柄内，避免检查路径后再次按绝对路径访问的竞态。
	for _, name := range strings.Split(strings.TrimPrefix(absolute, volumeRoot), string(filepath.Separator)) {
		if name == "" {
			continue
		}
		next, openErr := openLocalStorageDirectory(root, name, create)
		_ = root.Close()
		if openErr != nil {
			return nil, openErr
		}
		root = next
	}
	return root, nil
}

func openLocalStorageDirectory(parent *os.Root, name string, create bool) (*os.Root, error) {
	info, err := parent.Lstat(name)
	if errors.Is(err, os.ErrNotExist) && create {
		if err := parent.Mkdir(name, 0700); err != nil && !errors.Is(err, os.ErrExist) {
			return nil, err
		}
		info, err = parent.Lstat(name)
	}
	if err != nil {
		return nil, err
	}
	if !info.IsDir() || info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
		return nil, errors.New("本机存储目录必须为真实目录，不能使用链接")
	}
	child, err := parent.OpenRoot(name)
	if err != nil {
		return nil, err
	}
	opened, err := child.Stat(".")
	if err != nil || !os.SameFile(info, opened) {
		_ = child.Close()
		if err != nil {
			return nil, err
		}
		return nil, errors.New("本机存储目录在打开时发生变化")
	}
	return child, nil
}

func saveLocalStorageObject(object model.StorageObject, data []byte) (err error) {
	if err := validateLocalObjectKey(object.ObjectKey); err != nil {
		return err
	}
	root, err := openLocalStorageRoot(true)
	if err != nil {
		return err
	}
	defer root.Close()
	temporary := ".upload-" + uuid.NewString()
	file, err := root.OpenFile(temporary, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer func() {
		if cleanupErr := root.Remove(temporary); cleanupErr != nil && !errors.Is(cleanupErr, os.ErrNotExist) {
			err = errors.Join(err, fmt.Errorf("清理本机存储临时文件失败: %w", cleanupErr))
		}
	}()
	written, writeErr := file.Write(data)
	if writeErr == nil && written != len(data) {
		writeErr = io.ErrShortWrite
	}
	if writeErr == nil {
		writeErr = file.Sync()
	}
	if err := errors.Join(writeErr, file.Close()); err != nil {
		return err
	}
	if _, err := root.Lstat(object.ObjectKey); !errors.Is(err, os.ErrNotExist) {
		if err != nil {
			return err
		}
		return errors.New("本机存储对象已存在")
	}
	if err := root.Rename(temporary, object.ObjectKey); err != nil {
		return err
	}
	if _, err := repository.SaveStorageObject(object); err != nil {
		// 使用同一个目录句柄回滚，配置或目录名称变化也不会清理到别的位置。
		if cleanupErr := root.Remove(object.ObjectKey); cleanupErr != nil && !errors.Is(cleanupErr, os.ErrNotExist) {
			return errors.Join(err, fmt.Errorf("清理本机存储对象失败: %w", cleanupErr))
		}
		return err
	}
	return nil
}

func downloadLocalStorageObject(object model.StorageObject) (DownloadedStorageObject, error) {
	if err := validateLocalObjectKey(object.ObjectKey); err != nil {
		return DownloadedStorageObject{}, err
	}
	root, err := openLocalStorageRoot(false)
	if err != nil {
		return DownloadedStorageObject{}, err
	}
	defer root.Close()
	info, err := root.Lstat(object.ObjectKey)
	if err != nil {
		return DownloadedStorageObject{}, err
	}
	if !info.Mode().IsRegular() {
		return DownloadedStorageObject{}, errors.New("本机存储对象必须为普通文件")
	}
	file, err := root.Open(object.ObjectKey)
	if err != nil {
		return DownloadedStorageObject{}, err
	}
	opened, err := file.Stat()
	if err != nil || !opened.Mode().IsRegular() || !os.SameFile(info, opened) {
		_ = file.Close()
		if err != nil {
			return DownloadedStorageObject{}, err
		}
		return DownloadedStorageObject{}, errors.New("本机存储对象在打开时发生变化")
	}
	return DownloadedStorageObject{
		Object: object, Stream: file, LocalFile: file, ModTime: opened.ModTime(),
		ContentLength: opened.Size(), AcceptRanges: true,
	}, nil
}

func deleteLocalStorageObject(key string) error {
	if err := validateLocalObjectKey(key); err != nil {
		return err
	}
	root, err := openLocalStorageRoot(false)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer root.Close()
	info, err := root.Lstat(key)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("本机存储对象必须为普通文件")
	}
	if err := root.Remove(key); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
