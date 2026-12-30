package service

import (
	"encoding/json"
	"errors"
	"math"
	"net/url"
	"slices"
	"strings"

	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
)

type AccountChannelList struct {
	Channels     []model.ModelChannel            `json:"channels"`
	ModelChannel model.PublicModelChannelSetting `json:"modelChannel"`
}

func decodeAccountConfig(raw string) (map[string]json.RawMessage, error) {
	saved := map[string]json.RawMessage{}
	if strings.TrimSpace(raw) != "" && raw != "null" {
		if err := json.Unmarshal([]byte(raw), &saved); err != nil {
			return nil, err
		}
	}
	if saved == nil {
		saved = map[string]json.RawMessage{}
	}
	return saved, nil
}

func readAccountChannels(saved map[string]json.RawMessage) ([]model.ModelChannel, error) {
	var records []json.RawMessage
	if raw := saved["localChannels"]; raw != nil {
		if err := json.Unmarshal(raw, &records); err != nil {
			return nil, err
		}
	}
	// 旧版账号将工作流与转译分开保存，首次编辑时合并到对应渠道。
	var workflows []struct {
		ChannelID, Protocol string
		Workflows           []model.WorkflowEntry
	}
	var translations []struct{ ChannelID, ParameterTranslation string }
	if raw := saved["workflowChannels"]; raw != nil {
		if err := json.Unmarshal(raw, &workflows); err != nil {
			return nil, err
		}
	}
	if raw := saved["channelTranslations"]; raw != nil {
		if err := json.Unmarshal(raw, &translations); err != nil {
			return nil, err
		}
	}
	channels := make([]model.ModelChannel, 0, len(records))
	for _, raw := range records {
		ch := model.ModelChannel{Enabled: true, Personal: true}
		if err := json.Unmarshal(raw, &ch); err != nil {
			return nil, err
		}
		for _, item := range workflows {
			if item.ChannelID == ch.ID && item.Protocol == ch.Protocol {
				ch.Workflows = item.Workflows
				break
			}
		}
		for _, item := range translations {
			if item.ChannelID == ch.ID {
				ch.ParameterTranslation = item.ParameterTranslation
				break
			}
		}
		channels = append(channels, normalizeAccountChannel(ch))
	}
	return channels, nil
}

func normalizeAccountChannel(ch model.ModelChannel) model.ModelChannel {
	ch.Personal = true
	ch.Name = strings.TrimSpace(ch.Name)
	ch.BaseURL = strings.TrimRight(strings.TrimSpace(ch.BaseURL), "/")
	ch.APIKey = strings.TrimSpace(ch.APIKey)
	ch.UploadAPIKey = strings.TrimSpace(ch.UploadAPIKey)
	ch.Protocol = strings.ToLower(strings.TrimSpace(ch.Protocol))
	ch.DisabledModels = uniqueModelNames(ch.DisabledModels)
	ch.Models = slices.DeleteFunc(uniqueModelNames(ch.Models), func(m string) bool { return slices.Contains(ch.DisabledModels, m) })
	return normalizeModelChannel(ch)
}

func AccountChannels(userID string) ([]model.ModelChannel, error) {
	if userID == "" {
		return nil, safeMessageError{message: "请先登录"}
	}
	row, _, err := repository.GetUserConfig(userID)
	if err != nil {
		return nil, err
	}
	saved, err := decodeAccountConfig(row.ModelConfig)
	if err != nil {
		return nil, err
	}
	return readAccountChannels(saved)
}

func accountChannelIndex(channels []model.ModelChannel, id string) int {
	return slices.IndexFunc(channels, func(ch model.ModelChannel) bool { return ch.ID == id })
}

func AccountModelChannel(userID, id string) (model.ModelChannel, error) {
	channels, err := AccountChannels(userID)
	if err != nil {
		return model.ModelChannel{}, err
	}
	index := accountChannelIndex(channels, id)
	if index < 0 {
		return model.ModelChannel{}, safeMessageError{message: "渠道不存在或已删除"}
	}
	return channels[index], nil
}

func AccountSettings(userID string) (model.PublicSetting, error) {
	channels, err := AccountChannels(userID)
	if err != nil {
		return model.PublicSetting{}, err
	}
	return accountSettings(userID, channels)
}

func accountSettings(userID string, channels []model.ModelChannel) (model.PublicSetting, error) {
	settings, err := PublicSettings()
	if err != nil {
		return settings, err
	}
	catalog := &settings.ModelChannel
	personal := channelInfos(channels, nil, nil, "personal", userID)
	catalog.Channels = append(personal, catalog.Channels...)
	catalog.AvailableModels = uniqueModelNames(append(enabledChannelModels(channels), catalog.AvailableModels...))
	return settings, nil
}

func ListAccountChannels(userID string) (AccountChannelList, error) {
	channels, err := AccountChannels(userID)
	if err != nil {
		return AccountChannelList{}, err
	}
	settings, err := accountSettings(userID, channels)
	if err != nil {
		return AccountChannelList{}, err
	}
	for i := range channels {
		channels[i].APIKey = ""
		channels[i].UploadAPIKey = ""
	}
	return AccountChannelList{Channels: channels, ModelChannel: settings.ModelChannel}, nil
}

func resolveAccountChannel(ch model.ModelChannel, saved []model.ModelChannel) (model.ModelChannel, error) {
	id := strings.TrimSpace(ch.ID)
	ch.ID = id
	ch = normalizeAccountChannel(ch)
	if id != "" {
		index := accountChannelIndex(saved, id)
		if index < 0 {
			return ch, safeMessageError{message: "渠道不存在或已删除"}
		}
		old := saved[index]
		if old.BaseURL == ch.BaseURL && old.Protocol == ch.Protocol {
			if ch.APIKey == "" {
				ch.APIKey = old.APIKey
			}
			if ch.UploadAPIKey == "" {
				ch.UploadAPIKey = old.UploadAPIKey
			}
		}
	} else {
		ch.ID = newID("account-channel")
	}
	if ch.Protocol == "comfyui" {
		return ch, nil
	}
	target, err := url.Parse(ch.BaseURL)
	if err != nil || (target.Scheme != "https" && target.Scheme != "http") || target.Hostname() == "" || target.User != nil || target.RawQuery != "" || target.Fragment != "" {
		return ch, safeMessageError{message: "请填写有效的 HTTP 或 HTTPS 接口地址"}
	}
	if ch.APIKey == "" {
		return ch, safeMessageError{message: "请填写 API Key，修改地址或协议后需重新填写"}
	}
	return ch, nil
}

func SaveAccountChannel(userID string, ch model.ModelChannel) error {
	ch.Protocol = strings.ToLower(strings.TrimSpace(ch.Protocol))
	if strings.TrimSpace(ch.Name) == "" {
		return safeMessageError{message: "请填写渠道名称"}
	}
	if ch.Weight > math.MaxInt32 || ch.Timeout > math.MaxInt32 {
		return safeMessageError{message: "权重或超时超出可用范围"}
	}
	if _, err := ParameterTranslationModels(ch.ParameterTranslation); err != nil {
		return safeMessageError{message: "传参转译配置无效：" + err.Error()}
	}
	if ch.Protocol == "comfyui" && ch.BridgeID != "" {
		bridge, err := repository.GetComfyBridge(ch.BridgeID)
		if err != nil || bridge.OwnerScope != "personal" || bridge.OwnerID != userID {
			return safeMessageError{message: "请选择自己的 Bridge 设备"}
		}
	}
	return updateAccountChannels(userID, func(channels []model.ModelChannel) ([]model.ModelChannel, error) {
		resolved, err := resolveAccountChannel(ch, channels)
		if err != nil {
			return nil, err
		}
		if index := accountChannelIndex(channels, resolved.ID); index >= 0 {
			channels[index] = resolved
			return channels, nil
		}
		return append(channels, resolved), nil
	})
}

func DeleteAccountChannel(userID, id string) error {
	return updateAccountChannels(userID, func(channels []model.ModelChannel) ([]model.ModelChannel, error) {
		index := accountChannelIndex(channels, id)
		if index < 0 {
			return nil, safeMessageError{message: "渠道不存在或已删除"}
		}
		return slices.Delete(channels, index, index+1), nil
	})
}

func updateAccountChannels(userID string, update func([]model.ModelChannel) ([]model.ModelChannel, error)) error {
	if userID == "" {
		return safeMessageError{message: "请先登录"}
	}
	return repository.UpdateModelConfig(userID, func(raw string) (string, error) {
		saved, err := decodeAccountConfig(raw)
		if err != nil {
			return "", err
		}
		channels, err := readAccountChannels(saved)
		if err != nil {
			return "", err
		}
		channels, err = update(channels)
		if err != nil {
			return "", err
		}
		saved["localChannels"], err = json.Marshal(channels)
		if err != nil {
			return "", err
		}
		delete(saved, "workflowChannels")
		delete(saved, "channelTranslations")
		encoded, err := json.Marshal(saved)
		return string(encoded), err
	})
}

func AccountChannelModels(userID string, ch model.ModelChannel) ([]string, error) {
	channels, err := AccountChannels(userID)
	if err != nil {
		return nil, err
	}
	resolved, err := resolveAccountChannel(ch, channels)
	if err != nil {
		return nil, err
	}
	return fetchAdminChannelModels(resolved)
}

func SelectAccountModelChannel(userID, modelName, channelID string, publicOnly bool) (model.ModelChannel, bool, error) {
	channels, err := AccountChannels(userID)
	if err != nil {
		return model.ModelChannel{}, false, err
	}
	if channelID == "" {
		if matches := modelChannelsForModel(channels, modelName); len(matches) > 0 {
			return weightedModelChannel(matches), true, nil
		}
	} else if index := accountChannelIndex(channels, channelID); index >= 0 {
		ch := channels[index]
		if !modelChannelReady(ch) || !slices.Contains(ch.Models, modelName) {
			return model.ModelChannel{}, false, errors.New("指定模型渠道不可用")
		}
		return ch, true, nil
	}
	ch, err := SelectModelChannelForModel(modelName, channelID, publicOnly)
	return ch, false, err
}

// 已提交任务沿用所属账号和原始渠道，避免切换到同名模型的其他渠道。
func SelectUserLocalModelChannelForModel(userID, modelName, channelID string) (model.ModelChannel, error) {
	ch, err := AccountModelChannel(userID, channelID)
	if err != nil {
		return model.ModelChannel{}, err
	}
	if modelName == "" || ch.BaseURL == "" || ch.APIKey == "" || isWorkflowChannelProtocol(ch.Protocol) {
		return model.ModelChannel{}, errors.New("指定模型渠道不可用")
	}
	return ch, nil
}
