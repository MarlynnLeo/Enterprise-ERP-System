import { computed } from 'vue';
import { useAuthStore } from '@/stores/auth';
import {
  DEFAULT_AVATAR_FRAME,
  getAvatarFrameConfig,
  normalizeAvatarFrameId,
} from '@/utils/avatarFrames';

export const DEFAULT_RANKING_AVATAR = '/default-avatar.webp';

function formatRankingDuration(seconds, compact) {
  if (seconds <= 0) return '0分钟';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return compact ? `${hours}h ${minutes}m` : `${hours}小时${minutes}分钟`;
  return compact ? `${Math.max(minutes, 1)}m` : `${Math.max(minutes, 1)}分钟`;
}

export function useOnlineRankingPresentation(props, { compact = false, minimumProgress = 8 } = {}) {
  const auth = useAuthStore();
  const normalizedRankings = computed(() =>
    props.rankings.slice(0, 3).map((item, index) => {
      const rawSeconds = Number(
        item.totalSeconds ?? (Number(item.hours || 0) * 60 + Number(item.minutes || 0)) * 60
      );
      const totalSeconds = Number.isFinite(rawSeconds) ? Math.max(0, rawSeconds) : 0;
      const currentUser = auth.user;
      const isCurrentUser =
        item.userId != null &&
        currentUser?.id != null &&
        String(item.userId) === String(currentUser.id);
      const avatar = isCurrentUser ? currentUser.avatar : item.avatar;
      const avatarFrame = isCurrentUser ? currentUser.avatarFrame : item.avatarFrame;
      const rank = Number(item.rank);
      return {
        rank: Number.isSafeInteger(rank) && rank > 0 ? rank : index + 1,
        userId: item.userId,
        realName: item.realName || '未命名用户',
        avatar: avatar || DEFAULT_RANKING_AVATAR,
        avatarFrame: normalizeAvatarFrameId(avatarFrame, DEFAULT_AVATAR_FRAME),
        totalSeconds,
        displayTime: formatRankingDuration(totalSeconds, compact),
      };
    })
  );
  const hasRanking = computed(() => normalizedRankings.value.length > 0);
  const maxSeconds = computed(() =>
    Math.max(...normalizedRankings.value.map((entry) => entry.totalSeconds), 1)
  );
  const getProgress = (entry) =>
    entry?.totalSeconds > 0
      ? Math.min(
          100,
          Math.max(minimumProgress, Math.round((entry.totalSeconds / maxSeconds.value) * 100))
        )
      : 0;
  const getFrame = (frameId) => getAvatarFrameConfig(frameId, 'none');
  return { normalizedRankings, hasRanking, getProgress, getFrame };
}
