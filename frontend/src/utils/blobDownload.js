/**
 * 统一的二进制响应（Blob）下载辅助函数
 * 配合 Axios responseType: 'blob' 与拦截器 JSON 错误解码使用
 */
export function downloadBlobResponse(response, fallbackFilename = 'export.xlsx') {
  const raw = response?.data ?? response;
  const blob =
    raw instanceof Blob
      ? raw
      : new Blob([raw], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });

  let filename = fallbackFilename;
  const disposition =
    response?.headers?.['content-disposition'] ||
    response?.headers?.get?.('content-disposition') ||
    '';
  const utf8Match = /filename\*=UTF-8''([^;\s]+)/i.exec(disposition);
  const plainMatch = /filename=["']?([^"';]+)["']?/i.exec(disposition);
  if (utf8Match?.[1]) {
    try {
      filename = decodeURIComponent(utf8Match[1]);
    } catch {
      filename = utf8Match[1];
    }
  } else if (plainMatch?.[1]) {
    try {
      filename = decodeURIComponent(plainMatch[1]);
    } catch {
      filename = plainMatch[1];
    }
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
