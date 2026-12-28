// Provider list prices checked 2026-11-11. Estimates, never provider invoices.
const MODELS = Object.freeze({ image: 'fal-ai/nano-banana-2/edit', quick: 'fal-ai/kling-video/v2.5-turbo/pro/image-to-video', motion: 'fal-ai/kling-video/v3/standard/image-to-video', tryon: 'fal-ai/fashn/tryon/v1.6' });
const STUDIO_CREDIT_COSTS = Object.freeze({ quick_ad: 1, fashion_mannequin: 1, fashion_model_5s: 2, fashion_model_10s: 3, product_studio: 1, auto_cinematic: 4, auto_voiceover: 7, commercial_standard: 4, commercial_premium: 8 });
const MODES = Object.freeze({
  quick_ad: { studio: 'quick', duration: 5, images: 1, video: MODELS.quick, estimate: .43 },
  fashion_mannequin: { studio: 'fashion', duration: 5, images: 2, video: MODELS.quick, estimate: .51 },
  fashion_model_5s: { studio: 'fashion', duration: 5, images: 1, video: MODELS.motion, estimate: .5, approval: true },
  fashion_model_10s: { studio: 'fashion', duration: 10, images: 1, video: MODELS.motion, estimate: .92, approval: true },
  product_studio: { studio: 'product', duration: 5, images: 5, video: MODELS.quick, estimate: .43 },
  auto_cinematic: { studio: 'auto', duration: 10, images: 5, video: MODELS.motion, estimate: 1 },
  auto_voiceover: { studio: 'auto', duration: 15, images: 5, video: MODELS.motion, estimate: 1.54 },
  commercial_standard: { studio: 'commercial', duration: 22, estimate: 3.84 },
  // Premium is four Veo Fast scenes (6+8+8+8). 30s × $0.15 audio + 4 × $0.08 images.
  commercial_premium: { studio: 'commercial', duration: 30, estimate: 4.82 }
});
function presets(env = process.env) {
  return require('./fashionModels.json').map(model => {
    const override = env[`STUDIO_MODEL_${model.id.toUpperCase()}`];
    return /^https:\/\/res\.cloudinary\.com\//.test(override || '')
      ? { ...model, image: override, assetKey: undefined }
      : { ...model };
  });
}
function blank(value) {
  return value === undefined || value === null || String(value).trim() === '';
}
function providersReady(env) {
  return !!(env.FAL_KEY && env.CLOUDINARY_CLOUD_NAME && env.CLOUDINARY_API_KEY && env.CLOUDINARY_API_SECRET);
}
function workerEnabled(env = process.env) {
  if (env.STUDIO_WORKER_ENABLED === 'true') return true;
  // Fashion model jobs are on. Run them when Fal and Cloudinary are configured.
  return env.STUDIO_FASHION_MODELS !== 'false' && providersReady(env);
}
function marginClears(config, credits, env, rate, margin, overhead, marginSet, overheadSet) {
  const fee = Number(env.STUDIO_PAYMENT_FEE_RATE ?? .02);
  const valid = Number.isSafeInteger(credits) && credits > 0 && rate > 0 && Number.isFinite(rate) && margin >= 0 && margin < 1 && marginSet && overhead >= 0 && Number.isFinite(overhead) && overheadSet;
  const net = credits * 1250 * (1 - fee);
  return valid && fee >= 0 && fee < 1 && (net - (config.estimate + overhead) * rate) / net >= margin;
}
function quote(mode, env = process.env) {
  const config = MODES[mode];
  if (!config) throw Object.assign(new Error('Choose a supported studio mode.'), { statusCode: 400, quickAdSafe: true });
  const override = env[`STUDIO_CREDITS_${mode.toUpperCase()}`];
  const fixed = ['quick_ad','fashion_mannequin'].includes(mode);
  const credits = fixed || blank(override) ? STUDIO_CREDIT_COSTS[mode] : Number(override);
  const fashion = (mode === 'fashion_model_5s' || mode === 'fashion_model_10s') && env.STUDIO_FASHION_MODELS !== 'false';
  const product = mode === 'product_studio' && env.STUDIO_PRODUCT !== 'false';
  const rate = Number(env.USD_NGN_RATE), margin = Number(env.STUDIO_MIN_MARGIN), overhead = Number(env.STUDIO_OVERHEAD_USD);
  // Lowest existing bundle yield, less a configurable payment-fee buffer.
  let profitable = marginClears(config, credits, env, rate, margin, overhead, !blank(env.STUDIO_MIN_MARGIN), !blank(env.STUDIO_OVERHEAD_USD));
  // ₦1,600/$, 35% margin and $0.15 overhead still clears 2 and 3 credits. Use it when live pricing env is missing.
  if (!profitable && fashion) profitable = marginClears(config, credits, env, 1600, 0.35, 0.15, true, true);
  // Product Studio stays at 1 credit. ₦1,600/$, 20% margin and $0.10 overhead still clears that price.
  if (!profitable && product) profitable = marginClears(config, credits, env, 1600, 0.2, 0.1, true, true);
  const enabled = (env.STUDIO_ENABLED_MODES || '').split(',').map(item => item.trim()).includes(mode) || fashion || product;
  const assetsReady = !config.approval || presets(env).length > 0;
  const voiceReady = mode !== 'auto_voiceover' || !!(env.ELEVENLABS_API_KEY && env.ELEVENLABS_VOICE_ID && env.ELEVENLABS_COMMERCIAL_LICENSE === 'true');
  const configured = workerEnabled(env) && providersReady(env);
  const plannerReady = (!mode.startsWith('commercial_') && mode !== 'auto_voiceover') || !!env.OPENROUTER_API_KEY;
  const knownModels = !mode.startsWith('commercial_') || (!env.COMMERCIAL_IMAGE_MODEL || env.COMMERCIAL_IMAGE_MODEL === MODELS.image) &&
    (!env.COMMERCIAL_STANDARD_VIDEO_MODEL || env.COMMERCIAL_STANDARD_VIDEO_MODEL === 'fal-ai/veo3.1/fast/image-to-video');
  return { mode, ...config, credits, available: enabled && profitable && assetsReady && voiceReady && configured && plannerReady && knownModels,
    reason: !enabled ? '' : !profitable ? 'Pricing review in progress' : !assetsReady ? 'Model collection is being prepared' : !voiceReady ? 'Voiceover is being prepared' : !configured || !plannerReady ? 'Provider setup in progress' : !knownModels ? 'Provider pricing review required' : '', estimatedCostUsd: config.estimate };
}
function requireMode(mode, env = process.env) {
  const result = quote(mode, env);
  if (!result.available) throw Object.assign(new Error(result.reason || 'This studio is not open.'), { statusCode: 503, quickAdSafe: true });
  return result;
}
module.exports = { MODELS, MODES, STUDIO_CREDIT_COSTS, quote, requireMode, presets, workerEnabled };
