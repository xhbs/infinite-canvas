package service

import (
	"context"
	"crypto/tls"
	"fmt"
	"log"
	"mime"
	"net"
	"net/smtp"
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
	tasks, err := repository.ListDueVideoTaskEmailNotifications(retryBefore, 20)
	if err != nil {
		log.Printf("list pending video email notifications failed: %v", err)
		return
	}
	for _, task := range tasks {
		attemptedAt := videoTaskTime(time.Now())
		claimed, err := repository.ClaimVideoTaskEmailNotification(task.ID, attemptedAt, retryBefore)
		if err != nil || !claimed {
			if err != nil {
				log.Printf("claim video email notification failed id=%s err=%v", task.ID, err)
			}
			continue
		}
		go processVideoTaskEmailNotification(task, attemptedAt)
	}
}

func processVideoTaskEmailNotification(task model.VideoTask, attemptedAt string) {
	status, err := deliverVideoTaskEmail(task)
	if err != nil {
		status = "pending"
		log.Printf("video notification failed id=%s error_type=%T", task.ID, err)
	}
	if err := repository.UpdateVideoTaskEmailNotification(task.ID, status, attemptedAt); err != nil {
		log.Printf("update video notification failed id=%s err=%v", task.ID, err)
	}
}

func deliverVideoTaskEmail(task model.VideoTask) (string, error) {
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
	if !email.Enabled || !validDeliveryAddress(email.Recipient) {
		return "skipped", nil
	}
	if email.UseServer {
		if !serverSMTPAvailable() {
			return "", fmt.Errorf("SMTP unavailable")
		}
		email.Host = config.Cfg.SMTPHost
		email.Port = config.Cfg.SMTPPort
		email.TLSMode = config.Cfg.SMTPTLSMode
		email.Username = config.Cfg.SMTPUsername
		email.Password = config.Cfg.SMTPPassword
		email.From = config.Cfg.SMTPFrom
	}
	return "sent", sendVideoTaskEmail(task, email)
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
		_ = writer.Close()
		return err
	}
	if err := writer.Close(); err != nil {
		return err
	}
	// DATA 已确认接收，QUIT 失败时重试会导致重复发信。
	_ = client.Quit()
	return nil
}

func cleanEmailHeader(value string) string {
	return strings.NewReplacer("\r", " ", "\n", " ").Replace(strings.TrimSpace(value))
}
