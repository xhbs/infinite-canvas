package service

import "sync"

// 每条连接只保留各项目待补读的最近一次通知，慢连接不会阻塞提交。
type canvasChanges chan map[string]string

var (
	canvasEventsMu  sync.Mutex
	canvasListeners = make(map[string]map[canvasChanges]struct{})
)

func SubscribeCanvasChanges(userID string) (<-chan map[string]string, func()) {
	changes := make(canvasChanges, 1)
	canvasEventsMu.Lock()
	if canvasListeners[userID] == nil {
		canvasListeners[userID] = make(map[canvasChanges]struct{})
	}
	canvasListeners[userID][changes] = struct{}{}
	canvasEventsMu.Unlock()

	return changes, func() {
		canvasEventsMu.Lock()
		defer canvasEventsMu.Unlock()
		delete(canvasListeners[userID], changes)
		if len(canvasListeners[userID]) == 0 {
			delete(canvasListeners, userID)
		}
	}
}

func PublishCanvasChange(userID, projectID, updatedAt string) {
	canvasEventsMu.Lock()
	defer canvasEventsMu.Unlock()
	for changes := range canvasListeners[userID] {
		var pending map[string]string
		select {
		case pending = <-changes:
		default:
			pending = make(map[string]string)
		}
		pending[projectID] = updatedAt
		changes <- pending
	}
}
