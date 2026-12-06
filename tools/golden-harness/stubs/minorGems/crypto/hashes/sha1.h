#ifndef SHA1_STUB_H
#define SHA1_STUB_H
#include <string.h>
inline char *computeSHA1Digest( char * ) { char *r = new char[2]; strcpy( r, "0" ); return r; }
#endif
