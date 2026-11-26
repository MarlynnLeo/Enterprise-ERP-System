import { api, fastApi } from '../services/axiosInstance';

export const userApi = {
    login: (credentials) => api.post('/auth/login', credentials),
    logout: () => api.post('/auth/logout'),
    getProfile: () => api.get('/auth/profile'),
    getProfileFast: (config = {}) => fastApi.get('/auth/profile', config),
    updateProfile: (data) => api.put('/auth/profile', data),
    changePassword: (data) => api.put('/auth/change-password', data),
    updateAvatar: (formData) => api.put('/auth/users/avatar', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
    }),
    updateAvatarFrame: (frameId) => api.post('/auth/profile/avatar-frame', { frameId }),
    getUserMenus: () => api.get('/auth/menus'),
    getPermissions: (timestamp = Date.now()) => api.get('/auth/permissions', { params: { _t: timestamp } }),
    getTheme: (config = {}) => api.get('/auth/theme', config),
    getCustomNav: (config = {}) => api.get('/auth/custom-nav', config),
    saveCustomNav: (navPaths, config = {}) => api.post('/auth/custom-nav', { navPaths }, config),
    resetCustomNav: (config = {}) => api.delete('/auth/custom-nav', config),
    getUiPreferences: (params, config = {}) => api.get('/auth/ui-preferences', { ...config, params }),
    saveUiPreference: (data, config = {}) => api.put('/auth/ui-preferences', data, config),
    resetUiPreference: (scopeKey, config = {}) => api.delete('/auth/ui-preferences', { ...config, params: { scopeKey } }),
    updateTheme: (data, config = {}) => api.post('/auth/theme', data, config),
    getActivities: (params) => api.get('/user-activities', { params }),
    getStatistics: () => api.get('/user-activities/statistics'),
    exportActivities: (params) => api.get('/user-activities/export', {
        params,
        ...(params?.format === 'json' ? {} : { responseType: 'blob' })
    }),
    getOnlineTimeRanking: (params, config = {}) => api.get('/user-activities/online-time-ranking', { ...config, params })
};

export const todoApi = {
    getTodos: (params) => api.get('/todos', { params }),
    getAllTodos: (params) => api.get('/todos', { params }),
    getDashboardSummary: (params) => api.get('/todos/dashboard-summary', { params }),
    getTodo: (id) => api.get(`/todos/${id}`),
    createTodo: (data) => api.post('/todos', data),
    updateTodo: (id, data) => api.put(`/todos/${id}`, data),
    deleteTodo: (id) => api.delete(`/todos/${id}`),
    toggleTodoStatus: (id) => api.put(`/todos/${id}/toggle`, {}),
    getAvailableUsers: () => api.get('/todos/available-users')
};
