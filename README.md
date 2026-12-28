# SpreadFast

SpreadFast helps small businesses turn product photos into video ads for social media. A fashion designer can show a kaftan from the front and back, while a food seller can turn a single photo of a dish into a short video for WhatsApp or Instagram.

[Try SpreadFast](https://tryspreadfast.com)

## What you can create

| Studio | Start with | What you get |
| --- | --- | --- |
| AI Commercial | A product photo and a short brief | Standard is a 22-second, three-scene video (6+8+8) for 4 credits. Premium is a 30-second, four-scene video (6+8+8+8) for 8 credits, using the same fast video model. Add your logo or contact details if you want them in the ad. |
| Fashion Studio | Front and back photos for an invisible mannequin, or one front photo for an AI model | Mannequin is a five-second video for 1 credit. AI model is 5 seconds for 2 credits or 10 seconds for 3 credits. You review the outfit before the model video is made. |
| Quick Ad | One product photo | A five-second advertisement in Food Burst, Product Reveal, Social Pop or Attention Grabber. |
| Product Studio | Up to five photos of the same product | A five-second product video in Clean Showcase, Cinematic Reveal, Gentle Rotation or Lifestyle. 1 credit. |

Sign in, choose a format, and upload your photos. You can buy generation credits in naira through Paystack. Open **My Ads** to follow a generation, revisit previous ads, or download a finished video.

## Studio expansion

The [studio expansion](https://github.com/fatihu45/spreadfast/pull/39) brings these formats into one Create workspace and adds an AI model option to Fashion Studio. With that option, you review the outfit on the model before generating the video.

**Product Studio** is open for new videos. **Auto Studio** is no longer offered for new videos. Videos already made in Auto Studio stay in My Ads for playback and download. The Auto Studio generation pipeline remains in the API so those records, and a future reactivation, are not destroyed.

## Local development

The React frontend lives in `client/`. The Node.js and Express backend lives in `server/` and uses MongoDB for accounts, credits, and generation records.

Use Node.js 22 LTS or newer. Set `REACT_APP_API_URL=http://localhost:5000` in `client/.env.local`. Configure `MONGODB_URI` and `JWT_SECRET` in `server/.env`. Live video generation, media storage, and checkout also require their respective provider credentials on the server.

Start the API in one terminal:

```bash
cd server
npm ci
npm start
```

Start the frontend in another terminal from the repository root:

```bash
cd client
npm ci
npm start
```

Open [localhost:3000](http://localhost:3000). Run `npm test` from either directory to run its test suite, or `npm run build` from `client/` to build the frontend.
