package service

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log"
	"mime"
	"net"
	"net/smtp"
	"net/textproto"
	"net/url"
	"strings"
	"time"

	"github.com/tigerowo/infinite-canvas/config"
	"github.com/tigerowo/infinite-canvas/model"
	"github.com/tigerowo/infinite-canvas/repository"
)

// 节点轮询空闲时也要继续处理发信失败和进程重启时留下的通知。
func retryVideoTaskEmailNotifications() {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for range ticker.C {
		sendPendingVideoTaskEmailNotifications()
	}
}

func sendPendingVideoTaskEmailNotifications() {
	now := time.Now().UTC()
	retryBefore := videoTaskTime(now.Add(-time.Minute))
	tasks, err := repository.ListDueVideoTaskEmailNotifications(videoTaskTime(now), retryBefore, 20)
	if err != nil {
		log.Printf("list pending video email notifications failed: %v", err)
		return
	}
	for _, task := range tasks {
		attemptedAt := videoTaskTime(time.Now())
		claimed, err := repository.ClaimVideoTaskEmailNotification(task, attemptedAt)
		if err != nil || !claimed {
			if err != nil {
				log.Printf("claim video email notification failed id=%s err=%v", task.ID, err)
			}
			continue
		}
		go processVideoTaskEmailNotification(task, attemptedAt)
	}
}

var errEmailUncertain = errors.New("投递结果未确认，请先检查收件箱")
var emailRetryMinutes = []int{1, 5, 15, 60}

func emailFailure(err error) (string, bool) {
	var response *textproto.Error
	var network *net.OpError
	var certificate *tls.CertificateVerificationError
	switch {
	case errors.Is(err, errEmailUncertain):
		return errEmailUncertain.Error(), false
	case errors.As(err, &response):
		if response.Code == 535 {
			return "SMTP 认证失败，请检查用户名和授权码", false
		}
		return fmt.Sprintf("SMTP 拒绝投递（%d）", response.Code), response.Code >= 400 && response.Code < 500
	case errors.As(err, &certificate):
		return "SMTP 证书校验失败，请检查发件主机", false
	case errors.As(err, &network) && network.Op == "dial":
		return "连接 SMTP 服务器失败", true
	default:
		return "请检查 SMTP 服务器、加密方式和发件配置", false
	}
}

func processVideoTaskEmailNotification(task model.VideoTask, attemptedAt string) {
	task.EmailNextAt, task.EmailError = "", ""
	status, err := deliverVideoTaskEmail(&task)
	if status == "paused" {
		task.EmailNextAt = videoTaskTime(time.Now().Add(time.Minute))
	} else if status != "skipped" {
		task.EmailAttempts++
	}
	if err != nil {
		status = "failed"
		message, retry := emailFailure(err)
		task.EmailError = message
		if errors.Is(err, errEmailUncertain) {
			status = "unknown"
		}
		if retry && task.EmailAttempts <= len(emailRetryMinutes) {
			status = "pending"
			delay := time.Duration(emailRetryMinutes[task.EmailAttempts-1]) * time.Minute
			task.EmailNextAt = videoTaskTime(time.Now().Add(delay))
		}
	}
	task.EmailNotificationStatus = status
	if err := repository.UpdateVideoTaskEmailNotification(task, attemptedAt); err != nil {
		log.Printf("update video notification failed id=%s err=%v", task.ID, err)
	}
}

func VideoEmails(ctx context.Context, id, attemptedAt string) ([]map[string]any, error) {
	user, ok := UserFromContext(ctx)
	if !ok || user.ID == "" {
		return nil, safeMessageError{message: "请先登录"}
	}
	if id != "" {
		cfg, err := loadDeliveryConfig(user.ID)
		if err != nil {
			return nil, err
		}
		if !cfg.Email.Enabled {
			return nil, safeMessageError{message: "请先开启并保存邮件通知"}
		}
		queued, err := repository.RequeueVideoEmail(user.ID, id, attemptedAt)
		if err != nil {
			return nil, err
		}
		if !queued {
			return nil, safeMessageError{message: "通知状态已变化，请刷新"}
		}
		WakeVideoTaskPoller()
	}
	records, err := repository.RecentVideoEmails(user.ID)
	if err != nil {
		return nil, err
	}
	items := make([]map[string]any, 0, len(records))
	for _, record := range records {
		items = append(items, map[string]any{"id": record.ID, "model": record.Model, "completedAt": record.CompletedAt, "attemptedAt": record.EmailNotificationAttemptedAt, "attempts": record.EmailAttempts, "status": record.EmailNotificationStatus, "nextAt": record.EmailNextAt, "error": record.EmailError})
	}
	return items, nil
}

func deliverVideoTaskEmail(task *model.VideoTask) (string, error) {
	user, found, err := repository.GetUserByID(task.UserID)
	if err != nil {
		return "", err
	}
	if !found || user.Status != model.UserStatusActive {
		return "skipped", nil
	}
	cfg, err := loadDeliveryConfig(task.UserID)
	if err != nil {
		return "", err
	}
	email := cfg.Email
	if !email.Enabled {
		return "paused", nil
	}
	if task.EmailRecipient == "" {
		task.EmailRecipient = email.Recipient
	}
	email.Recipient = task.EmailRecipient
	if !validDeliveryAddress(email.Recipient) {
		return "", errors.New("收件邮箱无效")
	}
	if email.UseServer {
		if !serverSMTPAvailable() {
			return "", errors.New("SMTP unavailable")
		}
		email.Host = config.Cfg.SMTPHost
		email.Port = config.Cfg.SMTPPort
		email.TLSMode = config.Cfg.SMTPTLSMode
		email.Username = config.Cfg.SMTPUsername
		email.Password = config.Cfg.SMTPPassword
		email.From = config.Cfg.SMTPFrom
	}
	return "sent", sendVideoTaskEmail(*task, email)
}

func sendVideoTaskEmail(task model.VideoTask, email TaskEmailConfig) error {
	host := strings.TrimSpace(email.Host)
	address := net.JoinHostPort(host, email.Port)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	conn, err := safeProxyDialContext(ctx, "tcp", address, email.UseServer)
	if err != nil {
		return err
	}
	defer conn.Close()
	if err = conn.SetDeadline(time.Now().Add(15 * time.Second)); err != nil {
		return err
	}
	tlsConfig := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}
	if email.TLSMode == "ssl" {
		secure := tls.Client(conn, tlsConfig)
		if err = secure.HandshakeContext(ctx); err != nil {
			return err
		}
		conn = secure
	}
	client, err := smtp.NewClient(conn, host)
	if err != nil {
		return err
	}
	defer client.Close()
	if email.TLSMode == "starttls" {
		ok, _ := client.Extension("STARTTLS")
		if !ok {
			return fmt.Errorf("SMTP server does not support STARTTLS")
		}
		if err := client.StartTLS(tlsConfig); err != nil {
			return err
		}
	}
	auth := smtp.PlainAuth("", email.Username, email.Password, host)
	if err := client.Auth(auth); err != nil {
		return err
	}
	if err := client.Mail(email.From); err != nil {
		return err
	}
	if err := client.Rcpt(email.Recipient); err != nil {
		return err
	}
	writer, err := client.Data()
	if err != nil {
		return err
	}
	status := "成功"
	if IsFailedVideoTaskStatus(task.Status) {
		status = "失败"
	}
	completedAt := task.CompletedAt
	if completedAt == "" {
		completedAt = task.UpdatedAt
	}
	body := fmt.Sprintf("视频生成%s\r\n\r\n模型：%s\r\n任务 ID：%s\r\n来源：%s\r\n完成时间：%s\r\n", status, task.Model, task.ID, task.Source, completedAt)
	if task.Source == "canvas" && task.SourceID != "" {
		body += "节点 ID：" + cleanEmailHeader(task.SourceID) + "\r\n"
	}
	base := strings.TrimRight(strings.TrimSpace(config.Cfg.CanvasWebURL), "/")
	if base != "" && task.ProjectID != "" {
		body += "打开画布：" + base + "/canvas/" + url.PathEscape(task.ProjectID) + "\r\n"
	}
	if status == "成功" && task.VideoURL != "" {
		link := cleanEmailHeader(task.VideoURL)
		if strings.HasPrefix(link, "/api/files/") {
			link = base + link
		}
		body += "视频地址（请登录画布账号查看）：" + link + "\r\n"
	}
	if status == "失败" {
		body += "失败原因：" + cleanEmailHeader(firstVideoTaskValue(task.Error, task.ErrorDetail, "未知错误")) + "\r\n"
	}
	subject := mime.QEncoding.Encode("UTF-8", "视频生成"+status+" · "+cleanEmailHeader(task.Model))
	message := fmt.Sprintf("From: %s\r\nTo: %s\r\nSubject: %s\r\nDate: %s\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n%s", cleanEmailHeader(email.From), email.Recipient, subject, time.Now().Format(time.RFC1123Z), body)
	if _, err := writer.Write([]byte(message)); err != nil {
		return errEmailUncertain
	}
	if err := writer.Close(); err != nil {
		var response *textproto.Error
		if errors.As(err, &response) {
			return err
		}
		return errEmailUncertain
	}
	// DATA 已确认接收，QUIT 失败时重试会导致重复发信。
	_ = client.Quit()
	return nil
}

func cleanEmailHeader(value string) string {
	return strings.NewReplacer("\r", " ", "\n", " ").Replace(strings.TrimSpace(value))
}
