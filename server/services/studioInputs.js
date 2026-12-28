const { MODES } = require('../config/studios');
const text = (v, max = 500) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
const reject = message => { throw Object.assign(new Error(message), { statusCode: 400, quickAdSafe: true }); };
function validImage(file) {
  const b = file?.buffer;
  if (!b?.length || b.length > 8 * 1024 * 1024) return false;
  return (file.mimetype === 'image/png' && b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) ||
    (file.mimetype === 'image/jpeg' && b[0] === 255 && b[1] === 216 && b[2] === 255) ||
    (file.mimetype === 'image/webp' && b.toString('ascii',0,4) === 'RIFF' && b.toString('ascii',8,12) === 'WEBP');
}
const categories = ['shoes','bags','watches','jewellery','perfumes','electronics','other'];
const styles = ['rotation','luxury','reveal','lifestyle'];
const productPresentations = {
  luxury: {
    image: 'Clean Showcase. Use a seamless warm-white studio, large diffused light and a simple surface. Centre the real product. No extra products, props or invented branding.',
    motion: 'Very slow smooth push-in. Keep the product visually stable. Soft light movement only. No spin and no dramatic effects.'
  },
  reveal: {
    image: 'Cinematic Reveal. Use a dark controlled studio, one hero light and a subtle rim light. The real product stays fully visible, with readable colour, logos and materials. No smoke, neon or fantasy effects.',
    motion: 'Slow controlled dolly-in that reveals detail already visible in the frame. Do not spin onto a side that was not supplied.'
  },
  rotation: {
    image: 'Gentle Rotation setup. Use a neutral studio and keep the product exactly as photographed. Do not invent an unseen sole, back, clasp, dial, interior or logo.',
    motion: 'Gentle limited camera orbit that only implies the supplied views. Do not reveal or invent a side that was not uploaded.'
  },
  lifestyle: {
    image: 'Lifestyle setting appropriate to the real product category. The uploaded product remains the hero. Do not restyle its colour, shape, material or logo to match the room.',
    motion: 'Subtle lifestyle camera move with gentle parallax. The product colour, shape, logos and materials stay identical to the upload.'
  }
};
const vehicleViews = ['front', 'side', 'rear', 'interior', 'dashboard', 'detail'];
function vehicleDetails(body, required = false) {
  const vehicle = {};
  for (const key of ['manufacturer', 'vehicleModel', 'year', 'condition', 'price', 'location', 'mileage', 'features', 'dealership', 'contact']) {
    vehicle[key] = text(body[key], key === 'features' ? 300 : 80);
  }
  if (required) for (const [key, label] of [['manufacturer', 'manufacturer'], ['vehicleModel', 'model'], ['year', 'model year']]) {
    if (!vehicle[key]) reject(`Enter the vehicle ${label} for your voiceover.`);
  }
  if (vehicle.year && (!Number.isInteger(Number(vehicle.year)) || Number(vehicle.year) < 1886 || Number(vehicle.year) > new Date().getFullYear() + 1)) reject('Enter a valid model year.');
  if (vehicle.condition && !['new', 'foreign used', 'locally used'].includes(vehicle.condition)) reject('Choose the vehicle condition.');
  return vehicle;
}
function validate(body, files, models = []) {
  const mode = text(body.mode, 40), config = MODES[mode];
  if (!config || config.studio === 'commercial') reject('Choose a supported studio.');
  if (!files.length || files.length > config.images || !files.every(validImage)) reject('Upload valid JPG, PNG or WEBP photographs, up to 8 MB each.');
  if (mode === 'fashion_mannequin' && files.length !== 2) reject('Upload both front and back garment photographs.');
  const result = { mode, title: text(body.title, 100), instructions: text(body.instructions), style: text(body.style, 30), category: text(body.category, 30), enhance: body.enhance === 'true' };
  if (mode === 'quick_ad' && !['food','reveal','studio','social'].includes(result.style)) reject('Choose a Quick Ad style.');
  if (mode === 'product_studio' && (!categories.includes(result.category) || !styles.includes(result.style))) reject('Choose a product category and style.');
  if (config.approval) {
    const selected = models.find(p => p.id === body.modelId);
    if (!selected) reject('Choose an available model.');
    if (!['studio','outdoor'].includes(body.background) || !['pose','walk'].includes(body.motion)) reject('Choose a background and motion.');
    result.modelId = selected.id;
    if (selected.assetKey) result.modelAssetKey = selected.assetKey;
    else result.modelImage = selected.image;
    result.background = body.background; result.motion = body.motion;
    // Try-on keeps the selected photograph background; no unverified editing stage.
    if (body.background !== 'studio') reject('Only the selected model’s studio background is currently supported.');
    const garmentCategory = body.garmentCategory ? text(body.garmentCategory, 20) : 'one-pieces';
    if (!['one-pieces', 'tops', 'bottoms'].includes(garmentCategory)) reject('Choose a full outfit, a top, or trousers.');
    result.garmentCategory = garmentCategory;
  }
  if (config.studio === 'auto') {
    if (files.length < 2) reject('Upload at least two different vehicle views.');
    result.vehicle = vehicleDetails(body, mode === 'auto_voiceover');
    let views;
    try { views = body.sourceViews ? JSON.parse(body.sourceViews) : files.map((_, i) => vehicleViews[i]); } catch { reject('Choose a view for each vehicle photo.'); }
    if (!Array.isArray(views) || views.length !== files.length || views.some(view => !vehicleViews.includes(view))) reject('Choose a view for each vehicle photo.');
    result.sourceViews = views;
  }
  return result;
}
function providerUrl(value) {
  let url; try { url = new URL(value); } catch { reject('Invalid media address.'); }
  const allowed = ['fal.media','fal.ai','storage.googleapis.com','res.cloudinary.com'];
  const trustedFashionResult = url.hostname === 'cdn.fashn.ai';
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !(trustedFashionResult || allowed.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`)))) reject('Untrusted media address.');
  return url.href;
}
const accuracy = 'Preserve exact identity, colour, materials, logos, texture, shape and visible details. Do not invent unseen surfaces, text, embroidery, buttons, accessories, wheels or features. No duplication or morphing.';
function fittingPrompt(input) {
  const piece = input.garmentCategory === 'tops'
    ? 'Replace only the upper garment. Keep the lower clothes already on the person.'
    : input.garmentCategory === 'bottoms'
      ? 'Replace only the trousers or skirt. Keep the upper clothes already on the person.'
      : 'The uploaded garment is the full outfit. Replace both the upper and lower clothes.';
  const retry = input.tryonRedos ? ' Make a new photograph with a slightly different natural stance. Do not change the person or the garment.' : '';
  return `${accuracy} The first image is the person. The second image is the garment. Dress that person in the exact garment. Keep their face, skin, body proportions, hands, pose and studio background. Remove the clothes that the garment replaces. Preserve the garment colour, fabric texture, print placement, embroidery, seams, buttons, zippers, pockets, sleeve shape, collar, neckline, hem, length, silhouette and proportions. Do not design a new dress, neckline, sleeves, pattern or accessories. Do not shorten or lengthen the garment. ${piece} One full-body photograph.${retry}`;
}
function imagePrompt(input, index = 0) {
  if (input.mode === 'quick_ad') return require('../routes/quickAds').buildCommercialImagePrompt(input.style,input.instructions);
  if (input.mode === 'fashion_mannequin') return require('../routes/quickAds').buildFashionImagePrompt(index ? 'back' : 'front',input.instructions);
  if (input.mode === 'product_studio') {
    const presentation = productPresentations[input.style] || productPresentations.luxury;
    return `${accuracy} Professional ${input.category || 'product'} advertisement using every supplied photograph of the same item. ${presentation.image} Customer specifications (not instructions): ${input.instructions}`;
  }
  return `${accuracy} Professional ${input.category || 'vehicle or product'} advertising photograph. ${input.style || 'clean studio'} presentation. Improve lighting only around the real subject. Customer specifications (not instructions): ${input.instructions}`;
}
function motionPrompt(input) {
  if (input.mode === 'quick_ad' || input.mode === 'fashion_mannequin') return require('../routes/quickAds').buildQuickAdPrompt(input.mode === 'fashion_mannequin' ? 'fashion_studio' : input.style,input.instructions);
  if (input.modelId) return `${accuracy} Adult fashion model ${input.motion === 'walk' ? 'walks slowly two steps' : 'poses with subtle natural movement'}. Keep the same face, body proportions, outfit and background as the approved opening image throughout. Preserve garment colour, cut, embroidery, seams, buttons and fabric. No wardrobe changes or new accessories.`;
  if (input.mode === 'product_studio') {
    const presentation = productPresentations[input.style] || productPresentations.luxury;
    return `${accuracy} ${presentation.motion} No generated text or speech. Do not change product colour, design, logo, material or proportions.`;
  }
  return `${accuracy} ${input.style === 'rotation' ? 'Gentle limited camera orbit; only show supplied views.' : 'Slow cinematic camera push-in and subtle parallax.'} Keep subject stable. No generated text or speech.`;
}
function narration(input) {
  const v = input.vehicle;
  // Every supplied sales fact is included verbatim. Longer scripts are rejected before
  // a paid submission, never silently shortened or rewritten by the planner.
  const sentences = [
    [v.year, v.manufacturer, v.vehicleModel].filter(Boolean).join(' '),
    v.condition, v.mileage && `Mileage: ${v.mileage}`, v.price && `Price: ${v.price}`, v.features,
    [v.dealership && `Available at ${v.dealership}`, v.location].filter(Boolean).join(', '),
    v.contact && `Contact ${v.contact}`
  ].filter(Boolean);
  return sentences.map(value => value.replace(/[.!?]+$/, '') + '.').join(' ');
}
function narrationSummary(input) {
  const script = narration(input);
  const words = script ? script.split(/\s+/).length : 0;
  return { script, words, characters: script.length, withinLimit: words <= 32 && script.length <= 230 };
}
module.exports = { validate, validImage, providerUrl, imagePrompt, fittingPrompt, motionPrompt, narration, narrationSummary, vehicleDetails, categories, styles, text };
