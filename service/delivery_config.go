package service

import (
	"context"
	"encoding/json"
	"net/mail"
	"net/url"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/tigerowo/infinite-canvas/config"
	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
)

type DeliveryConfig struct {
	Revision   string          `json:"revision"`
	Upyun      UpyunConfig     `json:"upyun"`
	Email      TaskEmailConfig `json:"email"`
	ServerSMTP bool            `json:"serverSMTP,omitempty"`
}

type UpyunConfig struct {
	Enabled       bool   `json:"enabled"`
	Operator      string `json:"operator"`
	Password      string `json:"password"`
	HasPassword   bool   `json:"hasPassword,omitempty"`
	Bucket        string `json:"bucket"`
	PublicBaseURL string `json:"publicBaseUrl"`
}

type TaskEmailConfig struct {
	Enabled     bool   `json:"enabled"`
	Recipient   string `json:"recipient"`
	UseServer   bool   `json:"useServer"`
	Host        string `json:"host"`
	Port        string `json:"port"`
	TLSMode     string `json:"tlsMode"`
	Username    string `json:"username"`
	Password    string `json:"password"`
	HasPassword bool   `json:"hasPassword,omitempty"`
	From        string `json:"from"`
}

func decodeDeliveryConfig(raw string) (DeliveryConfig, error) {
	var cfg DeliveryConfig
	if raw == "" {
		cfg.Email.Port = "465"
		cfg.Email.TLSMode = "ssl"
		cfg.Email.UseServer = serverSMTPAvailable()
		return cfg, nil
	}
	err := json.Unmarshal([]byte(raw), &cfg)
	return cfg, err
}

func loadDeliveryConfig(userID string) (DeliveryConfig, error) {
	raw, err := repository.GetDeliveryConfig(userID)
	if err != nil {
		return DeliveryConfig{}, err
	}
	return decodeDeliveryConfig(raw)
}

func AccountDeliveryConfig(ctx context.Context, input *DeliveryConfig) (DeliveryConfig, error) {
	user, ok := UserFromContext(ctx)
	if !ok || user.ID == "" || user.Role == model.UserRoleGuest {
		return DeliveryConfig{}, safeMessageError{message: "请先登录"}
	}
	var cfg DeliveryConfig
	var err error
	if input == nil {
		cfg, err = loadDeliveryConfig(user.ID)
	} else {
		err = repository.UpdateDeliveryConfig(user.ID, func(raw string) (string, error) {
			old, err := decodeDeliveryConfig(raw)
			if err != nil {
				return "", err
			}
			if old.Revision != input.Revision {
				return "", safeMessageError{message: "配置已在其他窗口修改，请重新打开后再保存"}
			}
			cfg = *input
			if err := cfg.prepare(old); err != nil {
				return "", err
			}
			cfg.Revision = uuid.NewString()
			encoded, err := json.Marshal(cfg)
			return string(encoded), err
		})
	}
	if err != nil {
		return DeliveryConfig{}, err
	}
	cfg.Upyun.HasPassword = cfg.Upyun.Password != ""
	cfg.Email.HasPassword = cfg.Email.Password != ""
	cfg.Upyun.Password = ""
	cfg.Email.Password = ""
	cfg.ServerSMTP = serverSMTPAvailable()
	return cfg, nil
}

func (cfg *DeliveryConfig) prepare(old DeliveryConfig) error {
	cfg.ServerSMTP = false
	u := &cfg.Upyun
	u.HasPassword = false
	u.Operator = strings.TrimSpace(u.Operator)
	u.Bucket = strings.TrimSpace(u.Bucket)
	u.PublicBaseURL = strings.TrimRight(strings.TrimSpace(u.PublicBaseURL), "/")
	if u.Password == "" && u.Operator == old.Upyun.Operator && u.Bucket == old.Upyun.Bucket {
		u.Password = old.Upyun.Password
	}
	if u.Enabled {
		if u.Operator == "" || strings.ContainsAny(u.Operator, "\r\n:") || !upyunBucketPattern.MatchString(u.Bucket) || strings.TrimSpace(u.Password) == "" {
			return safeMessageError{message: "请填写又拍云操作员、密码和服务名，修改操作员或服务名后需重新输入密码"}
		}
		base, err := url.Parse(u.PublicBaseURL)
		if err != nil || base.Scheme != "https" || base.Hostname() == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" {
			return safeMessageError{message: "请填写又拍云公开 HTTPS 域名"}
		}
	}
	e := &cfg.Email
	e.HasPassword = false
	e.Recipient = strings.TrimSpace(e.Recipient)
	e.Host = strings.ToLower(strings.TrimSpace(e.Host))
	e.Port = strings.TrimSpace(e.Port)
	e.Username = strings.TrimSpace(e.Username)
	e.From = strings.TrimSpace(e.From)
	if e.Password == "" && e.Host == old.Email.Host && e.Username == old.Email.Username {
		e.Password = old.Email.Password
	}
	if !e.Enabled {
		return nil
	}
	if !validDeliveryAddress(e.Recipient) {
		return safeMessageError{message: "请填写有效的收件邮箱"}
	}
	if e.UseServer {
		if !serverSMTPAvailable() {
			return safeMessageError{message: "服务器未配置发件邮箱，请使用个人 SMTP"}
		}
		return nil
	}
	port, err := strconv.Atoi(e.Port)
	if err != nil || port < 1 || port > 65535 || e.Host == "" || strings.ContainsAny(e.Host, " \t\n\r/:@") || (e.TLSMode != "ssl" && e.TLSMode != "starttls") {
		return safeMessageError{message: "请检查 SMTP 主机名、端口和加密方式"}
	}
	if e.From == "" {
		e.From = e.Username
	}
	if !validDeliveryAddress(e.From) || e.Username == "" || e.Password == "" {
		return safeMessageError{message: "请填写发件邮箱、SMTP 用户名和授权码，修改主机或用户名后需重新输入授权码"}
	}
	return nil
}

func validDeliveryAddress(value string) bool {
	addr, err := mail.ParseAddress(value)
	return err == nil && addr.Address == value && !strings.ContainsAny(value, "\r\n")
}

func serverSMTPAvailable() bool {
	c := config.Cfg
	return c.SMTPHost != "" && c.SMTPUsername != "" && c.SMTPPassword != "" && c.SMTPFrom != "" && (c.SMTPTLSMode == "ssl" || c.SMTPTLSMode == "starttls")
}
