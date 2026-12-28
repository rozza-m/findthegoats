import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import zlib from 'zlib';
import {defineConfig, type Plugin} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

const LEVEL_SCAN_DIRS = ['assets/aistudio', 'levels'];
const WEBP_SCENE_QUALITY = 90;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ACCEPTED_KEYWORDS = new Set(['HiddenStudioLevel', 'HiddenCatsLevel']);
const ACCEPTED_SCHEMAS = new Set([
  'hidden-studio-level/v1',
  'hidden-cats-level/v1',
]);

interface ExtractedPngLevel {
  absPath: string;
  relSourcePath: string;
  url: string;
  fileName: string;
  metadata: Record<string, unknown>;
  thumbnailUrl: string | null;
  thumbnailBytes: Buffer | null;
  thumbnailMime: string | null;
}

function normalizeBasePath(raw?: string): string {
  if (!raw || raw.trim() === '' || raw.trim() === '/') return '/';
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, '');
  return `/${trimmed}/`;
}

function mimeToExtension(mime: string): string {
  const lower = mime.toLowerCase();
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('png')) return 'png';
  return 'webp';
}

function slugifyThumbName(relDir: string, fileName: string): string {
  return `${relDir}_${fileName.replace(/\.png$/i, '')}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Reads only the PNG chunks needed to extract IHDR dimensions, HiddenStudioLevel
 * metadata (iTXt/tEXt), and embedded 128px hsTb thumbnail bytes.
 */
function parsePngMetadataAndThumb(absPath: string): {
  metadata: Record<string, unknown>;
  thumbnailBytes: Buffer | null;
  thumbnailMime: string | null;
} | null {
  const fd = fs.openSync(absPath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (stat.size < 33) return null;

    // Pre-IDAT chunks fit in the first ~12 KB; read 64 KB first, fall back to full file if needed.
    let readLen = Math.min(stat.size, 64 * 1024);
    let buf = Buffer.alloc(readLen);
    fs.readSync(fd, buf, 0, readLen, 0);

    if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;

    const parseBuffer = (
      data: Buffer,
      stopAtIdat: boolean,
    ): {
      truncated: boolean;
      metadata: Record<string, unknown> | null;
      thumbnailBytes: Buffer | null;
      thumbnailMime: string | null;
    } => {
      let offset = 8;
      let ihdrWidth = 0;
      let ihdrHeight = 0;
      let iTxtPayload: string | null = null;
      let tExtPayload: string | null = null;
      let thumbnailBytes: Buffer | null = null;
      let thumbnailMime: string | null = null;

      while (offset + 12 <= data.length) {
        const length = data.readUInt32BE(offset);
        const type = data.toString('ascii', offset + 4, offset + 8);
        const dataStart = offset + 8;
        const dataEnd = dataStart + length;

        if (type === 'IDAT' && stopAtIdat) {
          break;
        }
        if (dataEnd + 4 > data.length) {
          return {
            truncated: true,
            metadata: null,
            thumbnailBytes: null,
            thumbnailMime: null,
          };
        }

        if (type === 'IHDR' && length >= 8) {
          ihdrWidth = data.readUInt32BE(dataStart);
          ihdrHeight = data.readUInt32BE(dataStart + 4);
        } else if (type === 'iTXt' && iTxtPayload === null) {
          const z1 = data.indexOf(0, dataStart);
          if (z1 !== -1 && z1 < dataEnd) {
            const keyword = data.toString('ascii', dataStart, z1);
            if (ACCEPTED_KEYWORDS.has(keyword) && z1 + 3 <= dataEnd) {
              const compFlag = data[z1 + 1];
              const compMethod = data[z1 + 2];
              const z2 = data.indexOf(0, z1 + 3);
              const z3 = z2 !== -1 && z2 < dataEnd ? data.indexOf(0, z2 + 1) : -1;
              if (z3 !== -1 && z3 < dataEnd) {
                const payload = data.subarray(z3 + 1, dataEnd);
                if (compFlag === 0) {
                  iTxtPayload = payload.toString('utf8');
                } else if (compFlag === 1 && compMethod === 0) {
                  iTxtPayload = zlib.inflateSync(payload).toString('utf8');
                }
              }
            }
          }
        } else if (type === 'tEXt' && tExtPayload === null) {
          const z1 = data.indexOf(0, dataStart);
          if (z1 !== -1 && z1 < dataEnd) {
            const keyword = data.toString('ascii', dataStart, z1);
            if (ACCEPTED_KEYWORDS.has(keyword)) {
              tExtPayload = data.toString('utf8', z1 + 1, dataEnd);
            }
          }
        } else if (type === 'hsTb' && thumbnailBytes === null && length > 4) {
          const z1 = data.indexOf(0, dataStart);
          if (z1 !== -1 && z1 + 1 < dataEnd) {
            thumbnailMime =
              data.toString('ascii', dataStart, z1).trim() || 'image/webp';
            thumbnailBytes = Buffer.from(data.subarray(z1 + 1, dataEnd));
          }
        } else if (type === 'IEND') {
          break;
        }

        offset = dataEnd + 4;
      }

      const rawJson = iTxtPayload ?? tExtPayload;
      if (!rawJson) {
        return {
          truncated: false,
          metadata: null,
          thumbnailBytes,
          thumbnailMime,
        };
      }

      const parsed = JSON.parse(rawJson) as Record<string, unknown>;
      if (
        typeof parsed.schemaVersion !== 'string' ||
        !ACCEPTED_SCHEMAS.has(parsed.schemaVersion) ||
        !Array.isArray(parsed.targets) ||
        parsed.targets.length === 0
      ) {
        return {
          truncated: false,
          metadata: null,
          thumbnailBytes: null,
          thumbnailMime: null,
        };
      }

      const dims = (parsed.dimensions ?? {}) as Record<string, unknown>;
      if (typeof dims.width !== 'number' || dims.width <= 0) {
        dims.width = ihdrWidth;
      }
      if (typeof dims.height !== 'number' || dims.height <= 0) {
        dims.height = ihdrHeight;
      }
      parsed.dimensions = dims;

      return {
        truncated: false,
        metadata: {
          schemaVersion: parsed.schemaVersion,
          levelId: parsed.levelId,
          title: parsed.title,
          targetLabel: parsed.targetLabel,
          ...(typeof parsed.createdAt === 'string'
            ? {createdAt: parsed.createdAt}
            : {}),
          dimensions: dims,
          gameplay: parsed.gameplay,
          targets: parsed.targets,
        },
        thumbnailBytes,
        thumbnailMime,
      };
    };

    let result = parseBuffer(buf, true);
    if ((result.truncated || !result.metadata) && readLen < stat.size) {
      readLen = stat.size;
      buf = Buffer.alloc(readLen);
      fs.readSync(fd, buf, 0, readLen, 0);
      result = parseBuffer(buf, false);
    }

    if (!result.metadata) return null;
    return {
      metadata: result.metadata,
      thumbnailBytes: result.thumbnailBytes,
      thumbnailMime: result.thumbnailMime,
    };
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

function scanLevelDirectory(): ExtractedPngLevel[] {
  const publicDir = path.resolve(__dirname, 'public');
  const discovered: ExtractedPngLevel[] = [];

  for (const relDir of LEVEL_SCAN_DIRS) {
    const absDir = path.join(publicDir, relDir);
    if (!fs.existsSync(absDir)) continue;
    const entries = fs
      .readdirSync(absDir, {withFileTypes: true})
      .filter(
        (entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.png'),
      )
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const absPath = path.join(absDir, entry.name);
      const parsed = parsePngMetadataAndThumb(absPath);
      if (!parsed) continue;

      const slug = slugifyThumbName(relDir, entry.name);
      const thumbExt = parsed.thumbnailMime
        ? mimeToExtension(parsed.thumbnailMime)
        : 'webp';
      const thumbRelPath = parsed.thumbnailBytes
        ? `level-thumbs/${slug}.${thumbExt}`
        : null;
      const sceneRelPath = `level-scenes/${slug}.webp`;

      discovered.push({
        absPath,
        relSourcePath: `${relDir}/${entry.name}`,
        url: sceneRelPath,
        fileName: entry.name,
        metadata: parsed.metadata,
        thumbnailUrl: thumbRelPath,
        thumbnailBytes: parsed.thumbnailBytes,
        thumbnailMime: parsed.thumbnailMime,
      });
    }
  }

  return discovered;
}

function levelsManifestPlugin(base: string): Plugin {
  const manifestPath = `${base}levels-manifest.json`;
  const thumbPrefix = `${base}level-thumbs/`;
  const scenePrefix = `${base}level-scenes/`;
  let builtSourcePaths: string[] = [];

  return {
    name: 'levels-manifest-plugin',
    configureServer(server) {
      let cachedThumbs = new Map<string, {bytes: Buffer; mime: string}>();
      let cachedSceneSources = new Map<string, string>();
      const encodedSceneCache = new Map<
        string,
        {signature: string; bytes: Buffer}
      >();

      const refreshScan = () => {
        const items = scanLevelDirectory();
        const nextThumbs = new Map<string, {bytes: Buffer; mime: string}>();
        const nextSceneSources = new Map<string, string>();
        for (const item of items) {
          if (item.thumbnailUrl && item.thumbnailBytes) {
            nextThumbs.set(item.thumbnailUrl, {
              bytes: item.thumbnailBytes,
              mime: item.thumbnailMime ?? 'image/webp',
            });
          }
          nextSceneSources.set(item.url, item.absPath);
        }
        cachedThumbs = nextThumbs;
        cachedSceneSources = nextSceneSources;
        return items;
      };

      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? '').split('?')[0];

        if (pathname === '/levels-manifest.json' || pathname === manifestPath) {
          const items = refreshScan();
          const payload = JSON.stringify({
            files: items.map((item) => ({
              url: item.url,
              fileName: item.fileName,
              metadata: item.metadata,
              thumbnailUrl: item.thumbnailUrl,
            })),
          });
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          res.end(payload);
          return;
        }

        if (
          pathname.startsWith('/level-thumbs/') ||
          pathname.startsWith(thumbPrefix)
        ) {
          if (cachedThumbs.size === 0) {
            refreshScan();
          }
          const relKey = pathname.startsWith(thumbPrefix)
            ? `level-thumbs/${pathname.slice(thumbPrefix.length)}`
            : pathname.slice(1);
          const thumb = cachedThumbs.get(relKey);
          if (thumb) {
            res.setHeader('Content-Type', thumb.mime);
            res.setHeader('Cache-Control', 'public, max-age=3600');
            res.end(thumb.bytes);
            return;
          }
        }

        if (
          pathname.startsWith('/level-scenes/') ||
          pathname.startsWith(scenePrefix)
        ) {
          if (cachedSceneSources.size === 0) {
            refreshScan();
          }
          const relKey = pathname.startsWith(scenePrefix)
            ? `level-scenes/${pathname.slice(scenePrefix.length)}`
            : pathname.slice(1);
          const absPath = cachedSceneSources.get(relKey);
          if (absPath && fs.existsSync(absPath)) {
            const stat = fs.statSync(absPath);
            const signature = `${stat.mtimeMs}:${stat.size}`;
            const cached = encodedSceneCache.get(relKey);
            if (cached && cached.signature === signature) {
              res.setHeader('Content-Type', 'image/webp');
              res.setHeader('Cache-Control', 'public, max-age=3600');
              res.end(cached.bytes);
              return;
            }

            void sharp(absPath)
              .webp({quality: WEBP_SCENE_QUALITY})
              .toBuffer()
              .then((bytes) => {
                encodedSceneCache.set(relKey, {signature, bytes});
                res.setHeader('Content-Type', 'image/webp');
                res.setHeader('Cache-Control', 'public, max-age=3600');
                res.end(bytes);
              })
              .catch((err) => {
                next(err);
              });
            return;
          }
        }

        next();
      });
    },
    async generateBundle() {
      const items = scanLevelDirectory();
      builtSourcePaths = items.map((item) => item.relSourcePath);

      const encodedScenes = await Promise.all(
        items.map(async (item) => {
          const webpBytes = await sharp(item.absPath)
            .webp({quality: WEBP_SCENE_QUALITY})
            .toBuffer();
          return {item, webpBytes};
        }),
      );

      for (const {item, webpBytes} of encodedScenes) {
        if (item.thumbnailUrl && item.thumbnailBytes) {
          this.emitFile({
            type: 'asset',
            fileName: item.thumbnailUrl,
            source: item.thumbnailBytes,
          });
        }
        this.emitFile({
          type: 'asset',
          fileName: item.url,
          source: webpBytes,
        });
      }

      this.emitFile({
        type: 'asset',
        fileName: 'levels-manifest.json',
        source: JSON.stringify({
          files: items.map((item) => ({
            url: item.url,
            fileName: item.fileName,
            metadata: item.metadata,
            thumbnailUrl: item.thumbnailUrl,
          })),
        }),
      });
    },
    closeBundle(error?: Error) {
      if (error) return;
      const distDir = path.resolve(__dirname, 'dist');
      for (const relSourcePath of builtSourcePaths) {
        const copiedPng = path.join(distDir, relSourcePath);
        if (fs.existsSync(copiedPng)) {
          fs.rmSync(copiedPng, {force: true});
        }
      }
    },
  };
}

export default defineConfig(() => {
  const base = normalizeBasePath(process.env.VITE_BASE_PATH);

  return {
    base,
    plugins: [
      react(),
      tailwindcss(),
      levelsManifestPlugin(base),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: base,
          name: 'Find the Goats',
          short_name: 'Find Goats',
          description:
            'An offline-first hidden object puzzle game with embedded PNG levels, smooth pan and zoom, and wobbly hint regions.',
          theme_color: '#FFFBF2',
          background_color: '#FFFBF2',
          display: 'standalone',
          start_url: base,
          scope: base,
          icons: [
            {
              src: `${base}pwa-192x192.png`,
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: `${base}pwa-512x512.png`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: `${base}pwa-maskable-512x512.png`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          maximumFileSizeToCacheInBytes: 25 * 1024 * 1024,
          globPatterns: ['**/*.{js,css,html,ico,png,svg,webp,woff,woff2,json}'],
          globIgnores: [
            'assets/aistudio/*.png',
            'levels/*.png',
            'level-scenes/*.webp',
          ],
          cleanupOutdatedCaches: true,
          runtimeCaching: [
            {
              urlPattern: ({sameOrigin, url}) =>
                sameOrigin &&
                /(?:level-scenes\/[^/]+\.webp|(?:assets\/aistudio|levels)\/[^/]+\.png)$/i.test(
                  url.pathname,
                ),
              handler: 'CacheFirst',
              options: {
                cacheName: 'find-the-goats-levels-v3',
                cacheableResponse: {
                  statuses: [200],
                },
                expiration: {
                  maxEntries: 64,
                  maxAgeSeconds: 60 * 60 * 24 * 90,
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: true,
          type: 'module',
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
