package model

// 只登记由服务端创建的临时对象，外部引用地址不进入回收队列。
type UpyunReference struct {
	ObjectKey  string `json:"-" gorm:"primaryKey;size:191"`
	UserID     string `json:"-" gorm:"index"`
	Bucket     string `json:"-"`
	Kind       string `json:"-"`
	TaskID     string `json:"-" gorm:"index"`
	CheckAfter int64  `json:"-" gorm:"index"`
}
