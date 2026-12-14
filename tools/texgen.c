// Tiling material textures for the terrain (all procedural, seamless):
//  rock_albedo.png  rock_normal.png  : fractured granite with strata and lichen
//  snow_normal.png                   : wind-packed snow grain and ripples
#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include <stdint.h>
#include <string.h>
#define N 1024
static float hashf(int x, int y, int s){ unsigned h = (unsigned)(x*374761393 + y*668265263 + s*1442695041); h = (h^(h>>13))*1274126177u; return ((h^(h>>16))&0xffffff)/16777215.0f; }
static float vnoise(float x, float y, int per, int s){ int xi=(int)floorf(x), yi=(int)floorf(y); float xf=x-xi, yf=y-yi; float u=xf*xf*(3-2*xf), v=yf*yf*(3-2*yf);
  int x0=((xi%per)+per)%per, y0=((yi%per)+per)%per, x1=(x0+1)%per, y1=(y0+1)%per;
  float a=hashf(x0,y0,s), b=hashf(x1,y0,s), c=hashf(x0,y1,s), d=hashf(x1,y1,s); return a+(b-a)*u+(c-a)*v+(a-b-c+d)*u*v; }
static float fbm(float x, float y, int per, int oct, int s){ float a=0.5f, sum=0; for(int i=0;i<oct;i++){ sum+=a*vnoise(x,y,per,s+i*17); x*=2; y*=2; per*=2; a*=0.5f; } return sum; }
// tiling worley (cell distance F1, F2) for fractured blocks
static void worley(float x, float y, int per, int s, float *f1, float *f2){ int xi=(int)floorf(x), yi=(int)floorf(y); float d1=1e9,d2=1e9;
  for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++){ int cx=xi+i, cy=yi+j; int wx=((cx%per)+per)%per, wy=((cy%per)+per)%per;
    float px=cx+hashf(wx,wy,s), py=cy+hashf(wx,wy,s+7); float d=sqrtf((px-x)*(px-x)+(py-y)*(py-y)); if(d<d1){d2=d1;d1=d;} else if(d<d2) d2=d; }
  *f1=d1; *f2=d2; }
static float H[N*N];
static void write_png_rgb(const char *path, unsigned char *rgb);
int main(){
  unsigned char *img = malloc(N*N*3);
  // ---- rock height: domain-warped angular blocks, each block a tilted facet, fine cracks between
  for(int y=0;y<N;y++) for(int x=0;x<N;x++){ float u=(float)x/N, v=(float)y/N;
    float wu = u + (fbm(u*3,v*3,3,4,5)-0.5f)*0.18f, wv = v + (fbm(u*3+7,v*3+3,3,4,6)-0.5f)*0.18f;
    float X=wu*5, Y=wv*7.5f; int xi=(int)floorf(X), yi=(int)floorf(Y); float d1=1e9,d2=1e9; int bx=0,by=0; float bpx=0,bpy=0;
    for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++){ int cx=xi+i, cy=yi+j; int wx=((cx%5)+5)%5, wy=((cy%8)+8)%8; float px=cx+hashf(wx,wy,3), py=cy+hashf(wx,wy,10);
      float d=sqrtf((px-X)*(px-X)+(py-Y)*(py-Y)*0.6f); if(d<d1){d2=d1;d1=d;bx=wx;by=wy;bpx=px;bpy=py;} else if(d<d2) d2=d; }
    float ga=(hashf(bx,by,20)-0.5f)*1.6f, gb=(hashf(bx,by,21)-0.5f)*1.6f;
    float facet = 0.5f + ga*(X-bpx) + gb*(Y-bpy) + (hashf(bx,by,22)-0.5f)*0.4f;
    float crack = fminf(1, (d2-d1)*9.0f); crack = crack*crack*(3-2*crack);
    float strata = sinf((wv*18 + fbm(u*4,v*4,4,4,21)*1.2f)*6.2831f)*0.5f+0.5f;
    float grain = fbm(u*48,v*48,48,4,41);
    H[y*N+x] = (0.55f*facet + 0.12f*strata + 0.08f*grain) * (0.35f + 0.65f*crack) + 0.25f*crack; }
  // rock albedo: grey granite with warm iron staining and pale lichen
  for(int y=0;y<N;y++) for(int x=0;x<N;x++){ float u=(float)x/N, v=(float)y/N; float h=H[y*N+x];
    float tone = 0.32f + 0.38f*h + 0.12f*(fbm(u*8,v*8,8,4,61)-0.5f);
    float stain = fmaxf(0, fbm(u*5,v*5,5,4,71)-0.55f)*2.2f; float lich = fmaxf(0, fbm(u*24,v*24,24,3,81)-0.68f)*3.0f;
    float r=tone*(1+0.25f*stain), g=tone*(1+0.08f*stain), b=tone*(1.03f-0.12f*stain);
    r = r*(1-lich)+0.62f*lich; g=g*(1-lich)+0.64f*lich; b=b*(1-lich)+0.52f*lich;
    float cr = 0.55f + 0.45f*fminf(1, H[y*N+x]*2.2f); r*=cr; g*=cr; b*=cr;
    img[(y*N+x)*3]=(unsigned char)fminf(255,r*255); img[(y*N+x)*3+1]=(unsigned char)fminf(255,g*255); img[(y*N+x)*3+2]=(unsigned char)fminf(255,b*255); }
  write_png_rgb("rock_albedo.png", img);
  // normals from height (tiling)
  #define HT(xx,yy) H[(((yy)%N+N)%N)*N + (((xx)%N+N)%N)]
  for(int y=0;y<N;y++) for(int x=0;x<N;x++){ float dx=(HT(x+1,y)-HT(x-1,y))*9.0f, dy=(HT(x,y+1)-HT(x,y-1))*9.0f; float l=sqrtf(dx*dx+dy*dy+1);
    img[(y*N+x)*3]=(unsigned char)((-dx/l*0.5f+0.5f)*255); img[(y*N+x)*3+1]=(unsigned char)((-dy/l*0.5f+0.5f)*255); img[(y*N+x)*3+2]=(unsigned char)((1/l*0.5f+0.5f)*255); }
  write_png_rgb("rock_normal.png", img);
  // ---- snow height: wind ripples + grain + soft pillows
  for(int y=0;y<N;y++) for(int x=0;x<N;x++){ float u=(float)x/N, v=(float)y/N;
    float warp = fbm(u*3,v*3,3,4,91)*2.0f;
    float rip = sinf((u*22 + v*6 + warp)*6.2831f); rip = rip*0.5f+0.5f; rip = powf(rip, 2.2f);
    float pill = fbm(u*4,v*4,4,5,101); float grain = fbm(u*64,v*64,64,3,111);
    H[y*N+x] = 0.35f*rip*(0.4f+0.6f*fbm(u*6,v*6,6,3,121)) + 0.45f*pill + 0.2f*grain; }
  for(int y=0;y<N;y++) for(int x=0;x<N;x++){ float dx=(HT(x+1,y)-HT(x-1,y))*3.0f, dy=(HT(x,y+1)-HT(x,y-1))*3.0f; float l=sqrtf(dx*dx+dy*dy+1);
    img[(y*N+x)*3]=(unsigned char)((-dx/l*0.5f+0.5f)*255); img[(y*N+x)*3+1]=(unsigned char)((-dy/l*0.5f+0.5f)*255); img[(y*N+x)*3+2]=(unsigned char)((1/l*0.5f+0.5f)*255); }
  write_png_rgb("snow_normal.png", img);
  return 0;
}
// minimal PNG writer (stored zlib blocks, no compression lib needed)
static unsigned crc_table[256]; static int crc_ready=0;
static unsigned crc(const unsigned char *b, size_t n, unsigned c){ if(!crc_ready){ for(unsigned i=0;i<256;i++){ unsigned k=i; for(int j=0;j<8;j++) k = k&1 ? 0xedb88320u^(k>>1) : k>>1; crc_table[i]=k; } crc_ready=1; } c=~c; for(size_t i=0;i<n;i++) c=crc_table[(c^b[i])&255]^(c>>8); return ~c; }
static void be32(unsigned char *p, unsigned v){ p[0]=v>>24; p[1]=v>>16; p[2]=v>>8; p[3]=v; }
static void chunk(FILE *f, const char *t, const unsigned char *d, unsigned n){ unsigned char h[8]; be32(h,n); memcpy(h+4,t,4); fwrite(h,1,8,f); if(n) fwrite(d,1,n,f); unsigned c=crc((const unsigned char*)t,4,0); c=crc(d,n,c); unsigned char cc[4]; be32(cc,c); fwrite(cc,1,4,f); }
#include <string.h>
static void write_png_rgb(const char *path, unsigned char *rgb){
  FILE *f=fopen(path,"wb"); const unsigned char sig[8]={137,80,78,71,13,10,26,10}; fwrite(sig,1,8,f);
  unsigned char ih[13]; be32(ih,N); be32(ih+4,N); ih[8]=8; ih[9]=2; ih[10]=0; ih[11]=0; ih[12]=0; chunk(f,"IHDR",ih,13);
  size_t raw = (size_t)N*(N*3+1); unsigned char *r = malloc(raw); for(int y=0;y<N;y++){ r[y*(N*3+1)]=0; memcpy(r+y*(N*3+1)+1, rgb+y*N*3, N*3); }
  size_t nb = (raw+65534)/65535; size_t zn = 2 + raw + nb*5 + 4; unsigned char *z = malloc(zn); size_t p=0; z[p++]=0x78; z[p++]=0x01;
  unsigned a=1,b=0; for(size_t i=0;i<raw;i++){ a=(a+r[i])%65521; b=(b+a)%65521; }
  for(size_t k=0;k<nb;k++){ size_t len = raw-k*65535 < 65535 ? raw-k*65535 : 65535; z[p++] = k==nb-1; z[p++]=len&255; z[p++]=len>>8; z[p++]=(~len)&255; z[p++]=((~len)>>8)&255; memcpy(z+p, r+k*65535, len); p+=len; }
  be32(z+p,(b<<16)|a); p+=4; chunk(f,"IDAT",z,(unsigned)p); chunk(f,"IEND",0,0); fclose(f); free(r); free(z); }
