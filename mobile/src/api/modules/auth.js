/**
 * 认证相关 API 模块
 */
import api from '../client'

export const authApi = {
  // 用户登录
  login(credentials) {
    return api.post('/auth/login', credentials)
  },

  // 用户登出
  logout() {
    return api.post('/auth/logout')
  },

  // 获取用户信息
  getUserProfile(config = {}) {
    return api.get('/auth/profile', config)
  },

  // 获取用户权限
  getPermissions(timestamp = Date.now()) {
    return api.get('/auth/permissions', { params: { _t: timestamp } })
  },

  // 获取/更新主题配置
  getTheme(config = {}) {
    return api.get('/auth/theme', config)
  },

  updateTheme(data, config = {}) {
    return api.post('/auth/theme', data, config)
  },

  // 更新用户资料
  updateProfile(data) {
    return api.put('/auth/profile', data)
  },

  // 修改密码
  changePassword(data) {
    return api.put('/auth/change-password', data)
  },

  // 上传头像
  uploadAvatar(formData) {
    return api.put('/auth/users/avatar', formData, {
      headers: { 'Content-Type': 'multipart/form-data' }
    })
  }
}
