'use strict';

let imageService = null;
let generation = 0;


// -----------------------------------------------------------------------------
// Core attachment
// -----------------------------------------------------------------------------

/**
 * 绑定当前 Roon Core 的 Image Service。
 *
 * @param {object} core - 提供 Image Service 的 Roon Core
 * @throws {Error} Image Service 不可用
 */
function attach(core) {
  detach();

  imageService = core?.services?.RoonApiImage;

  if (!imageService) {
    throw new Error('Roon Image service is unavailable');
  }
}


// -----------------------------------------------------------------------------
// Image requests
// -----------------------------------------------------------------------------

/**
 * 根据 Roon 提供的 image_key 获取图片数据。
 *
 * 对应官方 node-roon-api-image 的 get_image() 接口。
 *
 * 官方也支持通过 HTTP 直接请求图片：
 *
 * http://IP:PORT/api/image/image_key?scale=XXX&width=XXX&height=XXX&format=XXX
 *
 * 参数说明：
 * - image_key：图片标识，由 Roon API 其他服务提供。
 * - scale：缩放方式，可选 fit、fill、stretch。
 * - width：目标图片宽度；设置 scale 时需要提供。
 * - height：目标图片高度；设置 scale 时需要提供。
 * - format：图片格式，可选 image/jpeg、image/png。
 *
 * 不指定 scale 时，Roon 返回原始尺寸图片。
 * 不指定 format 时，由 Roon 自动选择图片格式。
 *
 * @param {string} imageKey - Roon 图片标识
 * @param {object} [options={}] - 图片处理选项
 * @param {'fit'|'fill'|'stretch'} [options.scale] - 缩放方式
 * @param {number} [options.width] - 目标宽度
 * @param {number} [options.height] - 目标高度
 * @param {'image/jpeg'|'image/png'} [options.format] - 图片格式
 * @returns {Promise<{contentType: string, buffer: Buffer}>}
 */
function getImage(imageKey, options = {}) {
  if (typeof imageKey !== 'string' || !imageKey.trim()) {
    return Promise.reject(new TypeError('Invalid image key'));
  }

  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    return Promise.reject(new TypeError('Invalid image options'));
  }

  if (!imageService) {
    throw new Error('Image service is not connected');
  }

  const service = imageService;
  const currentGeneration = generation;

  return new Promise((resolve, reject) => {
    service.get_image(imageKey, options, (error, contentType, buffer) => {
      if (currentGeneration !== generation) {
        reject(new Error('Roon Core changed during Image request'));
        return;
      }

      if (error) {
        reject(new Error(String(error)));
        return;
      }

      resolve({ contentType, buffer });
    });
  });
}



// -----------------------------------------------------------------------------
// Cleanup
// -----------------------------------------------------------------------------

/**
 * 解除当前 Image Service。
 *
 * 同时更新 generation，使旧 Core 尚未完成的图片请求失效。
 */
function detach() {
  generation++;
  imageService = null;
}


// -----------------------------------------------------------------------------
// Exports
// -----------------------------------------------------------------------------

module.exports = {
  attach,
  getImage,
  detach
};