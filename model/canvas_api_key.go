package model

import "time"

type CanvasAPIKey struct {
	ID        string    `json:"id" gorm:"primaryKey;size:64"`
	UserID    string    `json:"-" gorm:"index;size:64;not null"`
	Name      string    `json:"name" gorm:"size:80;not null"`
	TokenHash string    `json:"-" gorm:"uniqueIndex;size:64;not null"`
	CreatedAt time.Time `json:"createdAt"`
}
