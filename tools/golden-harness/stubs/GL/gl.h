// No-op OpenGL stub so original Primrose logic compiles headlessly.
#ifndef GL_STUB_H
#define GL_STUB_H
typedef float GLfloat;
#define GL_BLEND 0
#define GL_SRC_ALPHA 0
#define GL_ONE 0
#define GL_ONE_MINUS_SRC_ALPHA 0
#define GL_TRIANGLE_STRIP 0
#define GL_VERTEX_ARRAY 0
#define GL_FLOAT 0
#define GL_QUADS 0
#define GL_TEXTURE_2D 0
#define GL_COLOR_ARRAY 0
#define GL_TEXTURE_COORD_ARRAY 0
inline void glEnable(int) {}
inline void glDisable(int) {}
inline void glBlendFunc(int,int) {}
inline void glColor4f(float,float,float,float) {}
inline void glDrawArrays(int,int,int) {}
inline void glEnableClientState(int) {}
inline void glDisableClientState(int) {}
inline void glVertexPointer(int,int,int,const void*) {}
#endif
