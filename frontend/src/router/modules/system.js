/**
 * 系统管理模块路由
 */
import ModuleContainer from '../../components/common/ModuleContainer.vue'

export default {
    path: 'system',
    name: 'system',
    component: ModuleContainer,
    props: { moduleName: 'system' },
    meta: {
        requiresAuth: true,
        permission: 'system'
    },
    children: [
        {
            path: '',
            name: 'system-dashboard',
            redirect: '/system/users'
        },
        {
            path: 'users',
            name: 'system-users',
            component: () => import('../../views/system/Users.vue'),
            meta: {
                requiresAuth: true,
                permission: 'system:users'
            }
        },
        {
            path: 'departments',
            name: 'system-departments',
            component: () => import('../../views/system/Departments.vue'),
            meta: {
                requiresAuth: true,
                permission: 'system:departments'
            }
        },
        {
            path: 'permissions',
            name: 'system-permissions',
            component: () => import('../../views/system/Permissions.vue'),
            meta: {
                requiresAuth: true,
                permission: 'system:permissions'
            }
        },
        {
            path: 'business-types',
            name: 'system-business-types',
            component: () => import('../../views/system/BusinessTypes.vue'),
            meta: {
                requiresAuth: true,
                permission: 'system:business-types'
            }
        },
        {
            path: 'print',
            name: 'system-print',
            component: () => import('../../views/system/Print.vue'),
            meta: {
                requiresAuth: true,
                permission: 'system:print'
            }
        },
        {
            path: 'notifications',
            name: 'system-notifications',
            component: () => import('../../views/system/Notifications.vue'),
            meta: {
                requiresAuth: true,
                permission: 'system:notifications'
            }
        },
        {
            path: 'technical-communication',
            name: 'system-technical-communication',
            component: () => import('../../views/system/TechnicalCommunication.vue'),
            meta: {
                requiresAuth: true,
                permission: 'system:tech-comm'
            }
        },
        {
            path: 'workflow',
            name: 'system-workflow',
            component: () => import('../../views/system/WorkflowManagement.vue'),
            meta: {
                requiresAuth: true,
                permission: 'system:workflow'
            }
        },
        {
            path: 'workflow-approvals',
            name: 'system-workflow-approvals',
            component: () => import('../../views/system/WorkflowApprovals.vue'),
            meta: {
                requiresAuth: true,
                title: '我的审批',
                permission: ['system:workflow:use', 'system:workflow']
            }
        },
        {
            path: 'coding-rules',
            name: 'system-coding-rules',
            component: () => import('../../views/system/CodingRules.vue'),
            meta: {
                requiresAuth: true,
                permission: 'system:settings'
            }
        },
        {
            path: 'documents',
            name: 'system-documents',
            component: () => import('../../views/system/DocumentManagement.vue'),
            meta: {
                requiresAuth: true,
                permission: 'system:documents'
            }
        },
        {
            path: 'business-alerts',
            name: 'system-business-alerts',
            component: () => import('../../views/system/BusinessAlerts.vue'),
            meta: {
                requiresAuth: true,
                permission: 'system:business-alerts'
            }
        },
        {
            path: 'backup',
            name: 'system-backup',
            component: () => import('../../views/system/Backup.vue'),
            meta: {
                requiresAuth: true,
                permission: 'system:backup:view'
            }
        },
        {
            path: 'notification-rules',
            name: 'system-notification-rules',
            component: () => import('../../views/system/NotificationRules.vue'),
            meta: {
                requiresAuth: true,
                permission: 'system:notification-rules',
                title: '通知规则'
            }
        },
        {
            path: 'ai-config',
            name: 'system-ai-config',
            component: () => import('../../views/system/AiApiSettings.vue'),
            meta: {
                requiresAuth: true,
                permission: 'system:settings:read',
                title: 'AI 引擎与 API 管理'
            }
        },
    ]
}
