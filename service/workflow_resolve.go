package service

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"

	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
)

type ResolvedWorkflow struct {
	Channel    model.ModelChannel
	Entry      model.WorkflowEntry
	OwnerScope string
	OwnerID    string
}

func ResolveWorkflowForUser(user model.AuthUser, ref WorkflowRef) (ResolvedWorkflow, error) {
	return resolveWorkflowForUser(user, ref, true)
}

func resolveWorkflowForUser(user model.AuthUser, ref WorkflowRef, requireEntry bool) (ResolvedWorkflow, error) {
	if strings.TrimSpace(ref.ChannelID) == "" || strings.TrimSpace(ref.WorkflowID) == "" {
		return ResolvedWorkflow{}, errors.New("请选择有效工作流")
	}
	var channels []model.ModelChannel
	var personalWorkflows []struct {
		ChannelID string                `json:"channelId"`
		Protocol  string                `json:"protocol"`
		Workflows []model.WorkflowEntry `json:"workflows"`
	}
	ownerScope, ownerID := ref.Scope, user.ID
	switch ref.Scope {
	case "system":
		settings, err := repository.GetSettings()
		if err != nil {
			return ResolvedWorkflow{}, err
		}
		if allowed := uniqueModelNames(settings.Public.ModelChannel.AvailableWorkflows); requireEntry && len(allowed) > 0 && !slices.Contains(allowed, workflowBillingName(ref)) {
			return ResolvedWorkflow{}, errors.New("这条工作流未公开")
		}
		channels = settings.Private.Channels
		ownerID = "system"
	case "personal":
		if requireEntry {
			return ResolvedWorkflow{}, errors.New("请选择后台公开的工作流")
		}
		stored, exists, err := repository.GetUserConfig(user.ID)
		if err != nil {
			return ResolvedWorkflow{}, err
		}
		if !exists {
			return ResolvedWorkflow{}, errors.New("个人工作流配置未保存到账号")
		}
		var config struct {
			LocalChannels    []model.ModelChannel `json:"localChannels"`
			WorkflowChannels []struct {
				ChannelID string                `json:"channelId"`
				Protocol  string                `json:"protocol"`
				Workflows []model.WorkflowEntry `json:"workflows"`
			} `json:"workflowChannels"`
		}
		if err := json.Unmarshal([]byte(stored.ModelConfig), &config); err != nil {
			return ResolvedWorkflow{}, errors.New("个人工作流配置格式无效")
		}
		channels, personalWorkflows = config.LocalChannels, config.WorkflowChannels
	default:
		return ResolvedWorkflow{}, errors.New("工作流归属类型无效")
	}
	for _, channel := range channels {
		if channel.ID != ref.ChannelID {
			continue
		}
		if !isWorkflowChannelProtocol(channel.Protocol) {
			return ResolvedWorkflow{}, errors.New("目标渠道不是工作流渠道")
		}
		if ref.Scope == "personal" {
			for _, saved := range personalWorkflows {
				if saved.ChannelID == channel.ID && saved.Protocol == channel.Protocol {
					channel.Workflows = saved.Workflows
					break
				}
			}
		}
		if !requireEntry {
			return ResolvedWorkflow{Channel: channel, OwnerScope: ownerScope, OwnerID: ownerID}, nil
		}
		if err := validateWorkflowChannel(channel, ownerScope, ownerID); err != nil {
			return ResolvedWorkflow{}, err
		}
		for _, entry := range channel.Workflows {
			if entry.Kind != ref.Kind || entry.WorkflowID != ref.WorkflowID {
				continue
			}
			if err := validateWorkflowEntry(channel.Protocol, entry); err != nil {
				return ResolvedWorkflow{}, err
			}
			return ResolvedWorkflow{Channel: channel, Entry: entry, OwnerScope: ownerScope, OwnerID: ownerID}, nil
		}
		return ResolvedWorkflow{}, errors.New("工作流不存在或已删除")
	}
	return ResolvedWorkflow{}, errors.New("工作流渠道不存在或已删除")
}

func validateWorkflowChannel(channel model.ModelChannel, ownerScope, ownerID string) error {
	if !channel.Enabled {
		return errors.New("工作流渠道已停用")
	}
	if channel.Protocol == "comfyui" {
		bridge, err := repository.GetComfyBridge(channel.BridgeID)
		if err != nil || !bridge.Enabled || bridge.OwnerScope != ownerScope || bridge.OwnerID != ownerID {
			return errors.New("ComfyUI Bridge 不存在或无权使用")
		}
		return nil
	}
	if strings.TrimSpace(channel.APIKey) == "" {
		return errors.New("RunningHub 积分 API Key 未配置")
	}
	_, err := runningHubBaseURL(channel.BaseURL)
	return err
}

func validateWorkflowEntry(protocol string, entry model.WorkflowEntry) error {
	if entry.Provider != protocol {
		return errors.New("工作流来源与渠道协议不匹配")
	}
	if !entry.Enabled {
		return errors.New("这条工作流已停用")
	}
	if entry.Capability != "image" && entry.Capability != "video" && entry.Capability != "audio" {
		return errors.New("工作流用途无效")
	}
	if strings.TrimSpace(entry.WorkflowID) == "" || entry.Kind != "workflow" && (protocol != "runninghub" || entry.Kind != "app") {
		return errors.New("工作流类型或 ID 无效")
	}
	return nil
}
