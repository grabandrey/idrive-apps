/*
 * Rear Camera Recorder: ida-rearcap, which reads the picture the head unit is showing on one display plane.
 *
 * The rear camera's own stream goes straight to BMW's camera view, and a second reader could take it away from the
 * driver. So nothing here opens a camera. It asks the display driver (DRM) which framebuffer a plane shows, maps that
 * framebuffer read-only and copies it. No mode, plane, buffer or property is ever set.
 *
 *   ida-rearcap planes                                  one JSON line per card, then one per plane that shows something
 *   ida-rearcap still <card> <plane> <maxw>             one picture on stdout: "RCS1", w, h (u32), RGBA rows
 *   ida-rearcap grab  <card> <plane> <fps> <maxw> <q>   pictures until SIGTERM: "RCF1", bytes, ms (u32), w, h (u16), JPEG
 *   ida-rearcap decode                                  stdin: bytes, maxw (u32), JPEG (ours) ... stdout: "RCS1", w, h, RGBA
 *
 * <card> is a device (/dev/dri/card0), or "test:<format>:<tiling>": a made-up framebuffer that goes through the same
 * reading, scaling and JPEG code, for the tests.
 *
 * Formats: XRGB/ARGB, XBGR/ABGR, RGB565, XRGB2101010, NV12, YUYV, UYVY. Layouts: linear, X tiled, Y tiled (Intel).
 * Built by build.sh against glibc 2.17 for x86_64 and aarch64. MIT licensed.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <math.h>
#include <setjmp.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <time.h>
#include <unistd.h>
#include <drm/drm.h>
#include <drm/drm_fourcc.h>
#include <drm/drm_mode.h>
#include <drm/i915_drm.h>
#if defined(__x86_64__)
#include <smmintrin.h>
#endif

#define MAXDIM 8192
enum { LINEAR = 0, XTILED = 1, YTILED = 2 };

typedef struct {
	uint32_t w, h, format;
	uint32_t pitch[2], offset[2];
	int tiling;                     /* how the mapped bytes are laid out (the driver may already detile them) */
	int grey;                       /* where the colours are isn't known: brightness only */
	uint8_t *map[2];
	size_t len[2];
	const char *how;
} Image;

static char why[256];
static int fail(const char *what) { snprintf(why, sizeof(why), "%s: %s", what, strerror(errno)); return -1; }
static int no(const char *what) { snprintf(why, sizeof(why), "%s", what); return -1; }

static int xioctl(int fd, unsigned long req, void *arg)
{
	int r;
	do r = ioctl(fd, req, arg); while(r < 0 && (errno == EINTR || errno == EAGAIN));
	return r;
}

/* ---- the display driver ---- */
static int open_card(const char *path)
{
	int fd = open(path, O_RDWR | O_CLOEXEC);
	if(fd < 0)
		return fail(path);
	/* whoever opens a card first owns the display: give that up at once, it's the head unit's */
	ioctl(fd, DRM_IOCTL_DROP_MASTER, 0);
	struct drm_set_client_cap cap = { DRM_CLIENT_CAP_UNIVERSAL_PLANES, 1 };
	xioctl(fd, DRM_IOCTL_SET_CLIENT_CAP, &cap);
	return fd;
}

static void close_handle(int fd, uint32_t h)
{
	struct drm_gem_close c = { .handle = h };
	if(h)
		xioctl(fd, DRM_IOCTL_GEM_CLOSE, &c);
}

static size_t object_size(int fd, uint32_t handle)
{
	struct drm_prime_handle p = { .handle = handle, .flags = DRM_CLOEXEC, .fd = -1 };
	if(xioctl(fd, DRM_IOCTL_PRIME_HANDLE_TO_FD, &p) < 0)
		return 0;
	off_t end = lseek(p.fd, 0, SEEK_END);
	close(p.fd);
	return end > 0 ? (size_t)end : 0;
}

static uint32_t align(uint32_t v, uint32_t a) { return (v + a - 1) / a * a; }
static int is_yuv(uint32_t f) { return f == DRM_FORMAT_NV12 || f == DRM_FORMAT_YUYV || f == DRM_FORMAT_UYVY; }
static int bytes_per_pixel(uint32_t f)
{
	switch(f)
	{
	case DRM_FORMAT_XRGB8888: case DRM_FORMAT_ARGB8888: case DRM_FORMAT_XBGR8888: case DRM_FORMAT_ABGR8888:
	case DRM_FORMAT_XRGB2101010: case DRM_FORMAT_ARGB2101010: return 4;
	case DRM_FORMAT_RGB565: case DRM_FORMAT_YUYV: case DRM_FORMAT_UYVY: return 2;
	case DRM_FORMAT_NV12: return 1;
	}
	return 0;
}

/* the framebuffer's shape and its buffer handles (0: not given to us). Fills all of im but the mappings */
static int describe(int fd, uint32_t fb_id, Image *im, uint32_t handles[2], uint64_t *modifier, int *has_modifier)
{
	memset(im, 0, sizeof(*im));
	handles[0] = handles[1] = 0;
	*modifier = 0;
	*has_modifier = 0;
	struct drm_mode_fb_cmd2 f2 = { .fb_id = fb_id };
	if(xioctl(fd, DRM_IOCTL_MODE_GETFB2, &f2) == 0)
	{
		im->w = f2.width; im->h = f2.height; im->format = f2.pixel_format; im->how = "getfb2";
		for(int i = 0; i < 2; i++) { im->pitch[i] = f2.pitches[i]; im->offset[i] = f2.offsets[i]; handles[i] = f2.handles[i]; }
		for(int i = 2; i < 4; i++)
			if(f2.handles[i] && f2.handles[i] != handles[0] && f2.handles[i] != handles[1])
				close_handle(fd, f2.handles[i]);
		if(f2.flags & DRM_MODE_FB_MODIFIERS) { *has_modifier = 1; *modifier = f2.modifier[0]; }
		return 0;
	}
	/* kernels before 5.7: no format, only bits and depth */
	struct drm_mode_fb_cmd f = { .fb_id = fb_id };
	if(xioctl(fd, DRM_IOCTL_MODE_GETFB, &f) < 0)
		return fail("the framebuffer can't be read");
	im->w = f.width; im->h = f.height; im->pitch[0] = f.pitch; im->how = "getfb";
	handles[0] = f.handle;
	if(f.bpp == 32) im->format = f.depth == 30 ? DRM_FORMAT_XRGB2101010 : DRM_FORMAT_XRGB8888;
	else if(f.bpp == 16) im->format = f.depth ? DRM_FORMAT_RGB565 : DRM_FORMAT_YUYV;
	else if(f.bpp == 8 || f.bpp == 12)
	{
		im->format = DRM_FORMAT_NV12;
		im->pitch[1] = f.pitch;
		size_t size = f.handle ? object_size(fd, f.handle) : 0;
		uint32_t uv = f.pitch * align(f.height, 32);
		if((size_t)uv + (size_t)f.pitch * (f.height / 2) > size) uv = f.pitch * f.height;
		if((size_t)uv + (size_t)f.pitch * (f.height / 2) > size) im->grey = 1;
		im->offset[1] = uv;
	}
	return 0;
}

static uint8_t *map_handle(int fd, uint32_t handle, size_t len)
{
	uint64_t off;
	struct drm_i915_gem_mmap_gtt gtt = { .handle = handle };
	if(xioctl(fd, DRM_IOCTL_I915_GEM_MMAP_GTT, &gtt) == 0)
		off = gtt.offset;
	else
	{
		struct drm_mode_map_dumb d = { .handle = handle };
		if(xioctl(fd, DRM_IOCTL_MODE_MAP_DUMB, &d) < 0) { fail("this display driver doesn't let the picture be mapped"); return NULL; }
		off = d.offset;
	}
	void *p = mmap(NULL, len, PROT_READ, MAP_SHARED, fd, (off_t)off);
	if(p == MAP_FAILED) { fail("mapping the picture"); return NULL; }
	return p;
}

static void release(Image *im)
{
	for(int i = 0; i < 2; i++)
		if(im->map[i]) { munmap(im->map[i], im->len[i]); im->map[i] = NULL; }
}

static uint32_t plane_rows(const Image *im, int i) { return i ? (im->h + 1) / 2 : im->h; }

/* maps what the plane shows now. 1: the plane shows nothing. Release it with release() */
static int acquire(int fd, uint32_t plane_id, Image *im)
{
	memset(im, 0, sizeof(*im));
	struct drm_mode_get_plane p = { .plane_id = plane_id };
	if(xioctl(fd, DRM_IOCTL_MODE_GETPLANE, &p) < 0)
		return fail("no such plane");
	if(!p.fb_id || !p.crtc_id)
		return 1;
	uint32_t h[2];
	uint64_t mod;
	int has_mod, r = -1;
	if(describe(fd, p.fb_id, im, h, &mod, &has_mod) < 0)
		return -1;
	if(!h[0]) { no("the display driver doesn't hand out the picture (not root?)"); goto out; }
	if(!bytes_per_pixel(im->format)) { snprintf(why, sizeof(why), "picture format %.4s isn't supported", (char *)&im->format); goto out; }
	if(im->w < 16 || im->h < 16 || im->w > MAXDIM || im->h > MAXDIM || im->pitch[0] < im->w * bytes_per_pixel(im->format)) { no("a picture of a strange size"); goto out; }

	/* i915: a buffer with a fence reads as linear through its mapping; one tiled only by its modifier doesn't */
	struct drm_i915_gem_get_tiling t = { .handle = h[0] };
	int fenced = xioctl(fd, DRM_IOCTL_I915_GEM_GET_TILING, &t) == 0 && t.tiling_mode != I915_TILING_NONE;
	if(has_mod && !fenced)
	{
		if(mod == DRM_FORMAT_MOD_LINEAR) im->tiling = LINEAR;
		else if(mod == I915_FORMAT_MOD_X_TILED) im->tiling = XTILED;
		else if(mod == I915_FORMAT_MOD_Y_TILED) im->tiling = YTILED;
		else { snprintf(why, sizeof(why), "picture layout %llx isn't supported (compressed?)", (unsigned long long)mod); goto out; }
	}
	else if(has_mod && mod != I915_FORMAT_MOD_X_TILED && mod != I915_FORMAT_MOD_Y_TILED && mod != DRM_FORMAT_MOD_LINEAR)
	{
		snprintf(why, sizeof(why), "picture layout %llx isn't supported (compressed?)", (unsigned long long)mod);
		goto out;
	}

	int planes = im->format == DRM_FORMAT_NV12 && !im->grey ? 2 : 1;
	uint32_t tile_h = im->tiling == YTILED ? 32 : im->tiling == XTILED ? 8 : 1;
	for(int i = 0; i < planes; i++)
	{
		uint32_t handle = i && h[1] ? h[1] : h[0];
		im->len[i] = align(im->offset[i] + im->pitch[i] * align(plane_rows(im, i), tile_h), 4096);
		im->map[i] = map_handle(fd, handle, im->len[i]);
		if(!im->map[i]) { release(im); goto out; }
	}
	r = 0;
out:
	close_handle(fd, h[0]);
	if(h[1] != h[0])
		close_handle(fd, h[1]);
	return r;
}

/* ---- a made-up framebuffer (tests): a red, green, blue and white quarter, and a bar that moves with n ---- */
static void put_byte(uint8_t *base, uint32_t pitch, int tiling, uint32_t x, uint32_t y, uint8_t v);

static int test_image(const char *spec, unsigned n, Image *im)
{
	memset(im, 0, sizeof(*im));
	char fmt[8] = "", til[8] = "";
	sscanf(spec, "test:%7[a-z0-9]:%7[a-z]", fmt, til);
	im->w = 1280; im->h = 480; im->how = "test";
	im->tiling = !strcmp(til, "x") ? XTILED : !strcmp(til, "y") ? YTILED : LINEAR;
	im->format = !strcmp(fmt, "nv12") ? DRM_FORMAT_NV12 : !strcmp(fmt, "yuyv") ? DRM_FORMAT_YUYV : !strcmp(fmt, "uyvy") ? DRM_FORMAT_UYVY :
		!strcmp(fmt, "xb24") ? DRM_FORMAT_XBGR8888 : !strcmp(fmt, "rg16") ? DRM_FORMAT_RGB565 : !strcmp(fmt, "xr30") ? DRM_FORMAT_XRGB2101010 : DRM_FORMAT_XRGB8888;
	int bpp = bytes_per_pixel(im->format), planes = im->format == DRM_FORMAT_NV12 ? 2 : 1;
	for(int i = 0; i < planes; i++)
	{
		im->pitch[i] = align(im->w * bpp, 512);
		im->len[i] = align(im->pitch[i] * align(plane_rows(im, i), 32), 4096);
		im->map[i] = mmap(NULL, im->len[i], PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
		if(im->map[i] == MAP_FAILED) { im->map[i] = NULL; release(im); return fail("test"); }
	}
	for(uint32_t y = 0; y < im->h; y++)
		for(uint32_t x = 0; x < im->w; x++)
		{
			int q = (y >= im->h / 2) * 2 + (x >= im->w / 2), bar = x / 32 == n % 40;
			int r = q == 0 || q == 3, g = q == 1 || q == 3, b = q == 2 || q == 3;
			if(bar) r = g = b = 0;
			int Y = 16 + (66 * r + 129 * g + 25 * b) * 255 / 256, U = 128 + (-38 * r - 74 * g + 112 * b) * 255 / 256, V = 128 + (112 * r - 94 * g - 18 * b) * 255 / 256;
			uint8_t px[4];
			uint32_t v;
			switch(im->format)
			{
			case DRM_FORMAT_NV12:
				put_byte(im->map[0], im->pitch[0], im->tiling, x, y, Y);
				if(!(y & 1)) put_byte(im->map[1], im->pitch[1], im->tiling, x, y / 2, x & 1 ? V : U);
				continue;
			case DRM_FORMAT_YUYV: px[0] = Y; px[1] = x & 1 ? V : U; break;
			case DRM_FORMAT_UYVY: px[0] = x & 1 ? V : U; px[1] = Y; break;
			case DRM_FORMAT_RGB565: v = (r ? 31 << 11 : 0) | (g ? 63 << 5 : 0) | (b ? 31 : 0); memcpy(px, &v, 2); break;
			case DRM_FORMAT_XRGB2101010: v = (r ? 1023u << 20 : 0) | (g ? 1023 << 10 : 0) | (b ? 1023 : 0); memcpy(px, &v, 4); break;
			case DRM_FORMAT_XBGR8888: px[0] = r * 255; px[1] = g * 255; px[2] = b * 255; px[3] = 0; break;
			default: px[0] = b * 255; px[1] = g * 255; px[2] = r * 255; px[3] = 0;
			}
			for(int k = 0; k < bpp; k++)
				put_byte(im->map[0], im->pitch[0], im->tiling, x * bpp + k, y, px[k]);
		}
	return 0;
}

/* ---- reading rows ---- */
/* where byte x of row y is: X tiles are 512 bytes x 8 rows; Y tiles 128 bytes x 32 rows, in columns 16 bytes wide */
static size_t at(uint32_t pitch, int tiling, uint32_t x, uint32_t y)
{
	if(tiling == XTILED)
		return (size_t)(y / 8) * pitch * 8 + (size_t)(x / 512) * 4096 + (y % 8) * 512 + x % 512;
	if(tiling == YTILED)
		return (size_t)(y / 32) * pitch * 32 + (size_t)(x / 128) * 4096 + (size_t)(x % 128 / 16) * 512 + (y % 32) * 16 + x % 16;
	return (size_t)y * pitch + x;
}
static void put_byte(uint8_t *base, uint32_t pitch, int tiling, uint32_t x, uint32_t y, uint8_t v) { base[at(pitch, tiling, x, y)] = v; }

/* framebuffers are mapped write-combined: ordinary loads from them are very slow, streaming loads aren't */
#if defined(__x86_64__)
static int sse41;
__attribute__((target("sse4.1"))) static void copy_stream(uint8_t *dst, const uint8_t *src, size_t n)
{
	size_t head = (16 - ((uintptr_t)src & 15)) & 15;
	if(head > n) head = n;
	memcpy(dst, src, head);
	dst += head; src += head; n -= head;
	for(; n >= 16; n -= 16, dst += 16, src += 16)
		_mm_storeu_si128((__m128i *)dst, _mm_stream_load_si128((__m128i *)src));
	memcpy(dst, src, n);
}
#endif
static void copy(uint8_t *dst, const uint8_t *src, size_t n)
{
#if defined(__x86_64__)
	if(sse41) { copy_stream(dst, src, n); return; }
#endif
	memcpy(dst, src, n);
}

static void read_row(const Image *im, int i, uint32_t y, uint32_t bytes, uint8_t *dst)
{
	const uint8_t *base = im->map[i] + im->offset[i];
	uint32_t step = im->tiling == XTILED ? 512 : im->tiling == YTILED ? 16 : bytes;
	for(uint32_t x = 0; x < bytes; x += step)
		copy(dst + x, base + at(im->pitch[i], im->tiling, x, y), bytes - x < step ? bytes - x : step);
}

/* ---- a picture, scaled down by a whole number, as full-range YCbCr (what JPEG holds), one value per pixel ---- */
typedef struct { int w, h; uint8_t *p[3]; size_t cap; } Ycc;

static int ycc_size(Ycc *o, int w, int h)
{
	size_t n = (size_t)w * h;
	if(n > o->cap)
	{
		for(int i = 0; i < 3; i++) { free(o->p[i]); o->p[i] = malloc(n); }
		o->cap = n;
		if(!o->p[0] || !o->p[1] || !o->p[2]) { o->cap = 0; return no("out of memory"); }
	}
	o->w = w; o->h = h;
	return 0;
}
static uint8_t clip8(int v) { return v < 0 ? 0 : v > 255 ? 255 : v; }

static sigjmp_buf bus;
static volatile sig_atomic_t in_map;
static void on_bus(int s) { if(in_map) siglongjmp(bus, 1); signal(s, SIG_DFL); raise(s); }

static uint8_t row0[MAXDIM * 4 + 64], row1[MAXDIM * 4 + 64];

static int convert(const Image *im, int maxw, Ycc *o)
{
	int k = (im->w + maxw - 1) / maxw;
	if(k < 1) k = 1;
	int w = im->w / k, h = im->h / k, bpp = bytes_per_pixel(im->format);
	if(ycc_size(o, w, h) < 0)
		return -1;
	/* the head unit may free or resize the buffer while it's read: that's a missed picture, not a crash */
	if(sigsetjmp(bus, 1)) { in_map = 0; return no("the picture went away while it was read"); }
	in_map = 1;
	for(int y = 0; y < h; y++)
	{
		uint32_t sy = y * k + k / 2;
		uint8_t *Y = o->p[0] + (size_t)y * w, *U = o->p[1] + (size_t)y * w, *V = o->p[2] + (size_t)y * w;
		read_row(im, 0, sy, im->w * bpp, row0);
		if(im->format == DRM_FORMAT_NV12 && !im->grey)
			read_row(im, 1, sy / 2, (im->w + 1) / 2 * 2, row1);
		for(int x = 0; x < w; x++)
		{
			int a = 0, b = 0, c = 0;
			for(int j = 0; j < k; j++)
			{
				uint32_t sx = x * k + j, v;
				const uint8_t *p = row0 + sx * bpp;
				switch(im->format)
				{
				case DRM_FORMAT_NV12: a += p[0]; b += im->grey ? 128 : row1[sx & ~1u]; c += im->grey ? 128 : row1[sx | 1]; break;
				case DRM_FORMAT_YUYV: p = row0 + (sx & ~1u) * 2; a += p[(sx & 1) * 2]; b += p[1]; c += p[3]; break;
				case DRM_FORMAT_UYVY: p = row0 + (sx & ~1u) * 2; a += p[(sx & 1) * 2 + 1]; b += p[0]; c += p[2]; break;
				case DRM_FORMAT_RGB565: v = p[0] | p[1] << 8; a += (v >> 11) * 255 / 31; b += (v >> 5 & 63) * 255 / 63; c += (v & 31) * 255 / 31; break;
				case DRM_FORMAT_XRGB2101010: case DRM_FORMAT_ARGB2101010:
					memcpy(&v, p, 4); a += v >> 22 & 255; b += v >> 12 & 255; c += v >> 2 & 255; break;
				case DRM_FORMAT_XBGR8888: case DRM_FORMAT_ABGR8888: a += p[0]; b += p[1]; c += p[2]; break;
				default: a += p[2]; b += p[1]; c += p[0];
				}
			}
			a /= k; b /= k; c /= k;
			if(is_yuv(im->format))
			{
				/* video range to full range */
				Y[x] = clip8(((a - 16) * 298 + 128) >> 8);
				U[x] = clip8(128 + (((b - 128) * 291 + 128) >> 8));
				V[x] = clip8(128 + (((c - 128) * 291 + 128) >> 8));
			}
			else
			{
				Y[x] = (77 * a + 150 * b + 29 * c + 128) >> 8;
				U[x] = clip8(128 + ((-43 * a - 85 * b + 128 * c + 128) >> 8));
				V[x] = clip8(128 + ((128 * a - 107 * b - 21 * c + 128) >> 8));
			}
		}
	}
	in_map = 0;
	return 0;
}

/* ---- baseline JPEG, 4:2:0, the standard's own Huffman tables ---- */
static const uint8_t ZZ[64] = { 0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
	35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63 };
static const uint8_t QL[64] = { 16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
	18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99 };
static const uint8_t QC[64] = { 17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
	99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99 };
static const uint8_t DCL_N[16] = { 0, 1, 5, 1, 1, 1, 1, 1, 1 }, DCC_N[16] = { 0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1 };
static const uint8_t DC_V[12] = { 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 };
static const uint8_t ACL_N[16] = { 0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125 }, ACC_N[16] = { 0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 119 };
static const uint8_t ACL_V[162] = {
	0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08,
	0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28,
	0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59,
	0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89,
	0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6,
	0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2,
	0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa };
static const uint8_t ACC_V[162] = {
	0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91,
	0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26,
	0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58,
	0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87,
	0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4,
	0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda,
	0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa };
static const struct { const uint8_t *n, *v; int count, id; } HT[4] = { { DCL_N, DC_V, 12, 0x00 }, { ACL_N, ACL_V, 162, 0x10 }, { DCC_N, DC_V, 12, 0x01 }, { ACC_N, ACC_V, 162, 0x11 } };

typedef struct { uint8_t *b; size_t n, cap; uint64_t acc; int bits; int bad; } Out;
static void byte(Out *o, int v)
{
	if(o->n == o->cap)
	{
		size_t cap = o->cap ? o->cap * 2 : 1 << 18;
		uint8_t *b = realloc(o->b, cap);
		if(!b) { o->bad = 1; return; }
		o->b = b; o->cap = cap;
	}
	o->b[o->n++] = v;
}
static void word(Out *o, int v) { byte(o, v >> 8); byte(o, v & 255); }
static void bits(Out *o, uint32_t v, int n)
{
	o->acc = o->acc << n | (v & ((1u << n) - 1));
	o->bits += n;
	while(o->bits >= 8)
	{
		int b = o->acc >> (o->bits - 8) & 255;
		byte(o, b);
		if(b == 255) byte(o, 0);
		o->bits -= 8;
	}
}

static uint16_t hcode[4][256];
static uint8_t hlen[4][256];
static float cosv[8][8];        /* cosv[u][x] = c(u)/2 cos((2x+1)u pi/16) */
static void tables(void)
{
	for(int t = 0; t < 4; t++)
		for(int l = 0, c = 0, i = 0; l < 16; l++, c <<= 1)
			for(int j = 0; j < HT[t].n[l]; j++, i++, c++) { hcode[t][HT[t].v[i]] = c; hlen[t][HT[t].v[i]] = l + 1; }
	for(int u = 0; u < 8; u++)
		for(int x = 0; x < 8; x++)
			cosv[u][x] = (u ? 0.5 : 0.35355339059) * cos((2 * x + 1) * u * 3.14159265358979 / 16);
}

static void fdct(const float *in, float *out)
{
	float t[64];
	for(int y = 0; y < 8; y++)
	{
		const float *p = in + y * 8;
		float s[4], d[4];
		for(int i = 0; i < 4; i++) { s[i] = p[i] + p[7 - i]; d[i] = p[i] - p[7 - i]; }
		for(int u = 0; u < 8; u++) { const float *c = cosv[u], *q = u & 1 ? d : s; t[y * 8 + u] = q[0] * c[0] + q[1] * c[1] + q[2] * c[2] + q[3] * c[3]; }
	}
	for(int x = 0; x < 8; x++)
	{
		float s[4], d[4];
		for(int i = 0; i < 4; i++) { s[i] = t[i * 8 + x] + t[(7 - i) * 8 + x]; d[i] = t[i * 8 + x] - t[(7 - i) * 8 + x]; }
		for(int v = 0; v < 8; v++) { const float *c = cosv[v], *q = v & 1 ? d : s; out[v * 8 + x] = q[0] * c[0] + q[1] * c[1] + q[2] * c[2] + q[3] * c[3]; }
	}
}

static int category(int v) { v = abs(v); int n = 0; while(v) { n++; v >>= 1; } return n; }
static void block(Out *o, const float *px, const float *iq, int t, int *dc)
{
	float f[64];
	int q[64];
	fdct(px, f);
	for(int i = 0; i < 64; i++) { float v = f[ZZ[i]] * iq[i]; q[i] = (int)(v < 0 ? v - 0.5f : v + 0.5f); }
	int d = q[0] - *dc, n = category(d);
	*dc = q[0];
	bits(o, hcode[t][n], hlen[t][n]);
	if(n) bits(o, d < 0 ? d - 1 : d, n);
	int run = 0;
	for(int i = 1; i < 64; i++)
	{
		if(!q[i]) { run++; continue; }
		for(; run > 15; run -= 16) bits(o, hcode[t + 1][0xf0], hlen[t + 1][0xf0]);
		n = category(q[i]);
		bits(o, hcode[t + 1][run << 4 | n], hlen[t + 1][run << 4 | n]);
		bits(o, q[i] < 0 ? q[i] - 1 : q[i], n);
		run = 0;
	}
	if(run) bits(o, hcode[t + 1][0], hlen[t + 1][0]);
}

static int jpeg(const Ycc *s, int quality, Out *o)
{
	uint8_t q[2][64];
	float iq[2][64];
	int scale = quality < 50 ? 5000 / quality : 200 - quality * 2;
	for(int c = 0; c < 2; c++)
		for(int i = 0; i < 64; i++)
		{
			int v = ((c ? QC : QL)[ZZ[i]] * scale + 50) / 100;
			q[c][i] = v < 1 ? 1 : v > 255 ? 255 : v;
			iq[c][i] = 1.0f / q[c][i];
		}
	o->n = 0; o->acc = 0; o->bits = 0; o->bad = 0;
	word(o, 0xffd8);
	word(o, 0xffe0); word(o, 16);
	for(const char *p = "JFIF"; *p; p++) byte(o, *p);
	byte(o, 0); word(o, 0x0101); byte(o, 0); word(o, 1); word(o, 1); word(o, 0);
	for(int c = 0; c < 2; c++) { word(o, 0xffdb); word(o, 67); byte(o, c); for(int i = 0; i < 64; i++) byte(o, q[c][i]); }
	word(o, 0xffc0); word(o, 17); byte(o, 8); word(o, s->h); word(o, s->w); byte(o, 3);
	for(int c = 0; c < 3; c++) { byte(o, c + 1); byte(o, c ? 0x11 : 0x22); byte(o, c ? 1 : 0); }
	for(int t = 0; t < 4; t++)
	{
		word(o, 0xffc4); word(o, 19 + HT[t].count); byte(o, HT[t].id);
		for(int i = 0; i < 16; i++) byte(o, HT[t].n[i]);
		for(int i = 0; i < HT[t].count; i++) byte(o, HT[t].v[i]);
	}
	word(o, 0xffda); word(o, 12); byte(o, 3);
	for(int c = 0; c < 3; c++) { byte(o, c + 1); byte(o, c ? 0x11 : 0x00); }
	byte(o, 0); byte(o, 63); byte(o, 0);
	int dc[3] = { 0, 0, 0 };
	for(int my = 0; my < s->h; my += 16)
		for(int mx = 0; mx < s->w; mx += 16)
		{
			float b[64];
			for(int k = 0; k < 4; k++)
			{
				for(int y = 0; y < 8; y++)
				{
					int sy = my + (k >> 1) * 8 + y;
					if(sy >= s->h) sy = s->h - 1;
					for(int x = 0; x < 8; x++) { int sx = mx + (k & 1) * 8 + x; if(sx >= s->w) sx = s->w - 1; b[y * 8 + x] = s->p[0][(size_t)sy * s->w + sx] - 128.0f; }
				}
				block(o, b, iq[0], 0, &dc[0]);
			}
			for(int c = 1; c < 3; c++)
			{
				for(int y = 0; y < 8; y++)
				{
					int y0 = my + y * 2, y1 = y0 + 1;
					if(y0 >= s->h) y0 = s->h - 1;
					if(y1 >= s->h) y1 = s->h - 1;
					for(int x = 0; x < 8; x++)
					{
						int x0 = mx + x * 2, x1 = x0 + 1;
						if(x0 >= s->w) x0 = s->w - 1;
						if(x1 >= s->w) x1 = s->w - 1;
						const uint8_t *p = s->p[c];
						b[y * 8 + x] = (p[(size_t)y0 * s->w + x0] + p[(size_t)y0 * s->w + x1] + p[(size_t)y1 * s->w + x0] + p[(size_t)y1 * s->w + x1]) / 4.0f - 128.0f;
					}
				}
				block(o, b, iq[1], 2, &dc[c]);
			}
		}
	if(o->bits) bits(o, 0x7f, 8 - o->bits);
	word(o, 0xffd9);
	return o->bad ? no("out of memory") : 0;
}

/* ---- reading our own JPEGs back, for playing a clip on the car's screen ---- */
typedef struct { const uint8_t *p, *end; uint32_t acc; int n; int bad; } In;
static int getbit(In *s)
{
	if(!s->n)
	{
		if(s->p >= s->end) { s->bad = 1; return 0; }
		s->acc = *s->p++;
		if(s->acc == 255)
		{
			if(s->p < s->end && *s->p == 0) s->p++;
			else { s->bad = 1; return 0; }
		}
		s->n = 8;
	}
	return s->acc >> --s->n & 1;
}
static int getbits(In *s, int n) { int v = 0; while(n--) v = v << 1 | getbit(s); return v; }
static int gethuff(In *s, int t)
{
	int c = 0, first = 0, i = 0;
	for(int l = 0; l < 16; l++)
	{
		c = c << 1 | getbit(s);
		if(c - first < HT[t].n[l]) return HT[t].v[i + c - first];
		i += HT[t].n[l];
		first = (first + HT[t].n[l]) << 1;
	}
	s->bad = 1;
	return 0;
}
static int extend(int v, int n) { return n && v < 1 << (n - 1) ? v - (1 << n) + 1 : v; }

static void unblock(In *s, const uint8_t *q, int t, int *dc, uint8_t *out, int stride)
{
	float f[64] = { 0 }, m[64];
	int n = gethuff(s, t);
	*dc += extend(getbits(s, n), n);
	f[0] = *dc * q[0];
	for(int i = 1; i < 64 && !s->bad; i++)
	{
		int rs = gethuff(s, t + 1), r = rs >> 4;
		n = rs & 15;
		if(!n) { if(r < 15) break; i += 15; continue; }
		i += r;
		if(i > 63) { s->bad = 1; break; }
		f[ZZ[i]] = extend(getbits(s, n), n) * q[i];
	}
	for(int y = 0; y < 8; y++)
		for(int x = 0; x < 8; x++) { float v = 0; for(int u = 0; u < 8; u++) v += f[y * 8 + u] * cosv[u][x]; m[y * 8 + x] = v; }
	for(int y = 0; y < 8; y++)
		for(int x = 0; x < 8; x++) { float v = 0; for(int u = 0; u < 8; u++) v += m[u * 8 + x] * cosv[u][y]; out[y * stride + x] = clip8((int)(v + 128.5f)); }
}

/* only files as jpeg() writes them: 4:2:0, its component order, the standard tables */
static int unjpeg(const uint8_t *b, size_t n, Ycc *o)
{
	uint8_t q[2][64];
	int w = 0, h = 0;
	size_t i = 2;
	if(n < 4 || b[0] != 0xff || b[1] != 0xd8) return no("not a JPEG");
	for(;;)
	{
		if(i + 4 > n || b[i] != 0xff) return no("a broken JPEG");
		int m = b[i + 1];
		size_t len = b[i + 2] << 8 | b[i + 3];
		if(len < 2 || i + 2 + len > n) return no("a broken JPEG");
		const uint8_t *d = b + i + 4;
		if(m == 0xdb && len == 67 && d[0] < 2) memcpy(q[d[0]], d + 1, 64);
		if(m == 0xc0)
		{
			if(len != 17 || d[7] != 0x22 || d[10] != 0x11) return no("not one of our JPEGs");
			h = d[1] << 8 | d[2]; w = d[3] << 8 | d[4];
		}
		i += 2 + len;
		if(m == 0xda) break;
	}
	if(w < 1 || h < 1 || w > MAXDIM || h > MAXDIM) return no("a JPEG of a strange size");
	int W = align(w, 16), H = align(h, 16);
	if(ycc_size(o, W, H) < 0) return -1;
	In s = { b + i, b + n, 0, 0, 0 };
	int dc[3] = { 0, 0, 0 };
	for(int my = 0; my < H && !s.bad; my += 16)
		for(int mx = 0; mx < W && !s.bad; mx += 16)
		{
			for(int k = 0; k < 4; k++)
				unblock(&s, q[0], 0, &dc[0], o->p[0] + (size_t)(my + (k >> 1) * 8) * W + mx + (k & 1) * 8, W);
			for(int c = 1; c < 3; c++)
			{
				uint8_t t[64];
				unblock(&s, q[1], 2, &dc[c], t, 8);
				for(int y = 0; y < 16; y++)
					for(int x = 0; x < 16; x++) o->p[c][(size_t)(my + y) * W + mx + x] = t[y / 2 * 8 + x / 2];
			}
		}
	if(s.bad) return no("a broken JPEG");
	for(int c = 0; c < 3; c++)
		for(int y = 1; y < h; y++) memmove(o->p[c] + (size_t)y * w, o->p[c] + (size_t)y * W, w);
	o->w = w; o->h = h;
	return 0;
}

/* ---- output ---- */
static int put(const void *p, size_t n)
{
	const uint8_t *b = p;
	while(n)
	{
		ssize_t r = write(1, b, n);
		if(r < 0 && errno == EINTR) continue;
		if(r <= 0) return -1;
		b += r; n -= r;
	}
	return 0;
}
static int get(void *p, size_t n)
{
	uint8_t *b = p;
	while(n)
	{
		ssize_t r = read(0, b, n);
		if(r < 0 && errno == EINTR) continue;
		if(r <= 0) return -1;
		b += r; n -= r;
	}
	return 0;
}

static int put_rgba(const Ycc *s, int maxw)
{
	int k = (s->w + maxw - 1) / maxw;
	if(k < 1) k = 1;
	uint32_t w = s->w / k, h = s->h / k, head[3];
	if(!w || !h) return no("a picture too small");
	uint8_t *o = malloc((size_t)w * h * 4), *d = o;
	if(!o) return no("out of memory");
	for(uint32_t y = 0; y < h; y++)
		for(uint32_t x = 0; x < w; x++, d += 4)
		{
			int a = 0, b = 0, c = 0;
			for(int j = 0; j < k; j++)
				for(int i = 0; i < k; i++) { size_t at_ = (size_t)(y * k + j) * s->w + x * k + i; a += s->p[0][at_]; b += s->p[1][at_]; c += s->p[2][at_]; }
			a /= k * k; b = b / (k * k) - 128; c = c / (k * k) - 128;
			d[0] = clip8(a + ((359 * c + 128) >> 8));
			d[1] = clip8(a - ((88 * b + 183 * c + 128) >> 8));
			d[2] = clip8(a + ((454 * b + 128) >> 8));
			d[3] = 255;
		}
	memcpy(head, "RCS1", 4); head[1] = w; head[2] = h;
	int r = put(head, 12) || put(o, (size_t)w * h * 4) ? no("nobody reads the picture") : 0;
	free(o);
	return r;
}

/* ---- the commands ---- */
static int cmd_planes(void)
{
	int cards = 0;
	for(int c = 0; c < 8; c++)
	{
		char path[32], name[64] = "";
		snprintf(path, sizeof(path), "/dev/dri/card%d", c);
		if(access(path, F_OK)) continue;
		int fd = open_card(path);
		if(fd < 0) { printf("{\"card\":\"%s\",\"error\":\"%s\"}\n", path, why); continue; }
		cards++;
		struct drm_version v = { .name = name, .name_len = sizeof(name) - 1 };
		xioctl(fd, DRM_IOCTL_VERSION, &v);
		printf("{\"card\":\"%s\",\"driver\":\"%s\"}\n", path, name);
		uint32_t ids[128];
		struct drm_mode_get_plane_res r = { .plane_id_ptr = (uintptr_t)ids, .count_planes = 128 };
		if(xioctl(fd, DRM_IOCTL_MODE_GETPLANERESOURCES, &r) < 0) { close(fd); continue; }
		for(uint32_t i = 0; i < r.count_planes && i < 128; i++)
		{
			struct drm_mode_get_plane p = { .plane_id = ids[i] };
			if(xioctl(fd, DRM_IOCTL_MODE_GETPLANE, &p) < 0 || !p.fb_id || !p.crtc_id) continue;
			struct drm_mode_crtc m = { .crtc_id = p.crtc_id };
			xioctl(fd, DRM_IOCTL_MODE_GETCRTC, &m);
			Image im;
			uint32_t h[2];
			uint64_t mod;
			int has;
			if(describe(fd, p.fb_id, &im, h, &mod, &has) < 0)
			{
				printf("{\"card\":\"%s\",\"plane\":%u,\"crtc\":%u,\"error\":\"%s\"}\n", path, ids[i], p.crtc_id, why);
				continue;
			}
			char f[5] = { 0 };
			memcpy(f, &im.format, 4);
			for(int k = 0; k < 4; k++) if(f[k] < 32 || f[k] > 126 || f[k] == '"' || f[k] == '\\') f[k] = f[k] ? '?' : 0;
			printf("{\"card\":\"%s\",\"plane\":%u,\"crtc\":%u,\"screen\":[%u,%u],\"w\":%u,\"h\":%u,\"format\":\"%s\",\"yuv\":%s,\"modifier\":\"%llx\",\"how\":\"%s\",\"readable\":%s}\n",
				path, ids[i], p.crtc_id, m.mode_valid ? m.mode.hdisplay : 0, m.mode_valid ? m.mode.vdisplay : 0, im.w, im.h, f,
				is_yuv(im.format) ? "true" : "false", (unsigned long long)mod, im.how, h[0] ? "true" : "false");
			close_handle(fd, h[0]);
			if(h[1] != h[0]) close_handle(fd, h[1]);
		}
		close(fd);
	}
	if(!cards) { printf("{\"error\":\"no display driver (/dev/dri) that can be read\"}\n"); return 1; }
	return 0;
}

static int look(int fd, const char *card, uint32_t plane, unsigned n, int maxw, Ycc *y)
{
	Image im;
	int r = fd < 0 ? test_image(card, n, &im) : acquire(fd, plane, &im);
	if(r) return r;
	r = convert(&im, maxw, y);
	release(&im);
	return r;
}

static volatile sig_atomic_t stop;
static void on_stop(int s) { (void)s; stop = 1; }
static int64_t now_us(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return (int64_t)t.tv_sec * 1000000 + t.tv_nsec / 1000; }

static int cmd_grab(int fd, const char *card, uint32_t plane, int fps, int maxw, int quality)
{
	Ycc y = { 0 };
	Out o = { 0 };
	int64_t start = now_us(), next = start;
	int bad = 0, showing = -1;
	for(unsigned n = 0; !stop; n++)
	{
		int r = look(fd, card, plane, n, maxw, &y);
		int64_t t = now_us();
		if(r == 0) r = jpeg(&y, quality, &o);
		if((r == 0) != showing) { showing = r == 0; fprintf(stderr, "%s\n", showing ? "showing" : r == 1 ? "empty" : why); }
		if(r == 0)
		{
			bad = 0;
			uint32_t head[3] = { 0, o.n, (uint32_t)((t - start) / 1000) };
			uint16_t size[2] = { y.w, y.h };
			memcpy(head, "RCF1", 4);
			if(put(head, 12) || put(size, 4) || put(o.b, o.n)) return 0;
		}
		else if(r < 0 && ++bad >= fps * 5) { fprintf(stderr, "ERROR %s\n", why); return 1; }
		next += 1000000 / fps;
		t = now_us();
		if(next > t) usleep(next - t);
		else next = t;                  /* slower than asked: no catching up */
	}
	return 0;
}

static int cmd_decode(void)
{
	Ycc y = { 0 };
	uint8_t *b = NULL;
	for(;;)
	{
		uint32_t h[2];
		if(get(h, 8)) return 0;
		if(h[0] > 16u << 20 || h[1] < 16 || h[1] > MAXDIM) return 1;
		uint8_t *nb = realloc(b, h[0] + 1);
		if(!nb) return 1;
		b = nb;
		if(get(b, h[0])) return 0;
		if(unjpeg(b, h[0], &y) < 0 || put_rgba(&y, h[1]) < 0)
		{
			uint32_t none[3] = { 0, 0, 0 };
			memcpy(none, "RCS1", 4);
			fprintf(stderr, "%s\n", why);
			if(put(none, 12)) return 0;
		}
	}
}

static int num(const char *s, int lo, int hi) { int v = atoi(s); return v < lo ? lo : v > hi ? hi : v; }

int main(int argc, char **argv)
{
	const char *cmd = argc > 1 ? argv[1] : "";
	tables();
#if defined(__x86_64__)
	sse41 = __builtin_cpu_supports("sse4.1") != 0;
#endif
	signal(SIGPIPE, SIG_IGN);
	signal(SIGTERM, on_stop);
	signal(SIGINT, on_stop);
	signal(SIGBUS, on_bus);
	signal(SIGSEGV, on_bus);
	if(!strcmp(cmd, "planes")) return cmd_planes();
	if(!strcmp(cmd, "decode")) return cmd_decode();
	int still = !strcmp(cmd, "still") && argc == 5, grab = !strcmp(cmd, "grab") && argc == 7;
	if(!still && !grab)
	{
		fprintf(stderr, "usage: ida-rearcap planes | still <card> <plane> <maxw> | grab <card> <plane> <fps> <maxw> <quality> | decode\n");
		return 64;
	}
	const char *card = argv[2];
	int fd = -1;
	if(strncmp(card, "test:", 5) && (fd = open_card(card)) < 0) { fprintf(stderr, "ERROR %s\n", why); return 1; }
	if(grab)
		return cmd_grab(fd, card, strtoul(argv[3], NULL, 10), num(argv[4], 1, 30), num(argv[5], 160, 3840), num(argv[6], 20, 95));
	Ycc y = { 0 };
	int r = look(fd, card, strtoul(argv[3], NULL, 10), 0, num(argv[4], 64, 3840), &y);
	if(r == 0) r = put_rgba(&y, MAXDIM);
	if(r) { fprintf(stderr, "ERROR %s\n", r == 1 ? "the plane shows nothing" : why); return 1; }
	return 0;
}
