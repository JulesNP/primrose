// Stub: no persistent settings in the headless harness.
#ifndef SETTINGS_STUB_H
#define SETTINGS_STUB_H
#include <stddef.h>
#include "minorGems/util/stringUtils.h"
class SettingsManager {
    public:
        static void setDirectoryName( const char * ) {}
        static void setHashSalt( const char * ) {}
        static void setHashingOn( char ) {}
        static char *getStringSetting( const char * ) { return NULL; }
        static int getIntSetting( const char *, char *outFound ) {
            *outFound = false; return 0; }
        static void setSetting( const char *, const char * ) {}
        static void setSetting( const char *, int ) {}
    };
#endif
