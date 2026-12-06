// No-op drawing/sound stubs for the headless harness.
#include "spriteBank.h"
#include "numeral.h"
#include "sound.h"
void initSpriteBank() {}
void freeSpriteBank() {}
void drawSprite( SpriteHandle, float, float, float, float, Color *, float, float, float ) {}
void drawNumeral( int, float, float, Color *, float ) {}
void drawNumeralBig( int, float, float, Color *, float ) {}
void drawLetter( char, float, float, Color *, float ) {}
void drawLetterBig( char, float, float, Color *, float ) {}
void drawScorePip( int, float, float, Color *, float ) {}
void drawScore( int, float, float, Color *, float ) {}
void drawScoreBig( int, float, float, Color *, float ) {}
void drawCounter( int, float, float, Color *, float ) {}
void drawCounterBig( int, float, float, Color *, float ) {}
void drawString( char *, StringAlign, float, float, Color *, float ) {}
void drawStringBig( char *, StringAlign, float, float, Color *, float ) {}
void initSound() {}
void freeSound() {}
void setSoundPlaying( char ) {}
void playPlacementSound( int, float, float ) {}
void playClearingSound( int, int, int, float, float ) {}
char shouldFilterTextures() { return false; }
