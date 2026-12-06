// Headless driver for the ORIGINAL Primrose game logic (game.cpp et al).
// Plays random legal games (with occasional undo) and prints JSON fixtures
// used by the TypeScript engine's golden tests.
//
// Usage: ./harness <numGames> <rngSeedForMoveChoice>
#include <stdio.h>
#include <stdlib.h>
#include "game.h"
#include "gameControl.h"
#include "GridSpace.h"
#include "NextPieceDisplay.h"
#include "ColorPool.h"
#include "ScoreBundle.h"
#include "minorGems/util/SimpleVector.h"
#include "minorGems/util/random/CustomRandomSource.h"

extern int score;
extern char gameOver;
extern char piecePlaced;
extern GridSpace *spaces[7][7];
extern GridSpace *allSpaces[49];
extern NextPieceDisplay *nextPiece;
extern ColorPool *colorPool;
extern SimpleVector<char> moveHistory;
extern unsigned int gameSeed;
extern CustomRandomSource randSource;
void placeNextPieceAt( unsigned int inSpaceNumber );
void undoMove();

static Color *nextPieceColor() {
    // peek: NextPieceDisplay keeps the next color in mSpaces[0]
    return nextPiece->mSpaces[0]->getColor();
    }

static void settle() {
    // run frames until placement + clearing animations and score tallies end
    for( int f=0; f<400 && piecePlaced; f++ ) drawFrame();
    for( int f=0; f<60; f++ ) drawFrame();
    }

static void dumpBoard() {
    printf( "[" );
    for( int i=0; i<49; i++ ) {
        printf( "%s%d", i ? "," : "", allSpaces[i]->getColorIndex() );
        }
    printf( "]" );
    }

// replay mode: reads lines "seed actions" from stdin (actions: base49 moves,
// '-' = undo) and prints one JSON result per line
static int replayMode() {
    initFrameDrawer( 320, 480 );
    unsigned int seed;
    static char actions[20000];
    while( scanf( "%u %19999s", &seed, actions ) == 2 ) {
        char emptyMoves[1] = { '\0' };
        char name[5] = "test";
        playbackGame( new ScoreBundle( name, 0, seed, emptyMoves ) );
        drawFrame();
        settle();
                for( char *a = actions; *a; a++ ) {
            if( *a == '-' ) { undoMove(); settle(); continue; }
            int i = *a < 'a' ? *a - 'A' : *a - 'a' + 26;
            placeNextPieceAt( i );
            settle();
            }
        char *hist = moveHistory.getElementString();
        printf( "{\"seed\":%u,\"actions\":\"%s\",\"moves\":\"%s\",\"score\":%d,\"gameOver\":%s,\"level\":%d,\"board\":",
                seed, actions, hist, score, gameOver ? "true" : "false", colorPool->getLevel() );
        delete [] hist;
        dumpBoard();
        printf( "}\n" );
        fflush( stdout );
        }
    return 0;
    }

int main( int argc, char **argv ) {
    if( argc > 1 && argv[1][0] == 'r' ) return replayMode();
    int numGames = argc > 1 ? atoi( argv[1] ) : 5;
    srand( argc > 2 ? atoi( argv[2] ) : 1 );

    // seed list: a few fixed seeds plus random ones
    unsigned int fixedSeeds[] = { 0u, 1u, 12345u, 1244678400u, 4294967295u };

    initFrameDrawer( 320, 480 );

    printf( "{\"rng\":[" );
    {
        // raw RNG sequences for unit tests
        unsigned int seeds[] = { 0u, 1u, 12345u, 4294967295u };
        for( int s=0; s<4; s++ ) {
            CustomRandomSource r( seeds[s] );
            printf( "%s{\"seed\":%u,\"ints\":[", s ? "," : "", seeds[s] );
            for( int i=0; i<8; i++ ) printf( "%s%u", i ? "," : "", r.getRandomInt() );
            printf( "],\"floats\":[" );
            for( int i=0; i<8; i++ ) printf( "%s%.9g", i ? "," : "", (double)r.getRandomFloat() );
            printf( "],\"bounded\":[" );
            for( int i=0; i<8; i++ ) printf( "%s%d", i ? "," : "", r.getRandomBoundedInt( 0, i * 7 ) );
            printf( "]}" );
            }
    }
    printf( "],\"games\":[\n" );

    for( int g=0; g<numGames; g++ ) {
        unsigned int seed = g < 5 ? fixedSeeds[g]
            : (unsigned int)( ( (unsigned)rand() << 16 ) ^ (unsigned)rand() );

        // restart via playback bundle to force a specific seed
        char emptyMoves[1] = { '\0' };
        char name[5] = "test";
        playbackGame( new ScoreBundle( name, 0, seed, emptyMoves ) );
        drawFrame();  // processes mustRestart -> newGame() with seed
        settle();

        printf( "%s{\"seed\":%u,\"actions\":\"", g ? ",\n" : "", gameSeed );

        int moves = 0;
        SimpleVector<int> scoreAfter;
        while( !gameOver && moves < 4000 ) {
            char second = nextPiece->isSecondPiece();
            // occasional undo of first piece of a pair (one step only)
            if( second && moveHistory.size() > 0 && rand() % 9 == 0 ) {
                undoMove();
                settle();
                printf( "-" );
                }
            second = nextPiece->isSecondPiece();
            int legal[49]; int n = 0;
            for( int i=0; i<49; i++ ) {
                if( allSpaces[i]->isEmpty() && ( !second || allSpaces[i]->mActive ) ) {
                    legal[n++] = i;
                    }
                }
            if( n == 0 ) { printf( "!NOLEGAL" ); break; }
            int pick = legal[ rand() % n ];
            // half the games use a clustering heuristic so they survive long
            // enough to exercise level-ups and the end phase
            if( g % 2 == 1 && rand() % 8 != 0 ) {
                Color *c = nextPieceColor();
                int best = -1;
                for( int k=0; k<n; k++ ) {
                    int i = legal[k], x = i % 7, y = i / 7, sc = 0;
                    int nx[4] = { x, x+1, x, x-1 }, ny[4] = { y-1, y, y+1, y };
                    for( int d=0; d<4; d++ ) {
                        if( nx[d] < 0 || nx[d] > 6 || ny[d] < 0 || ny[d] > 6 ) { sc += 1; continue; }
                        GridSpace *s2 = spaces[ ny[d] ][ nx[d] ];
                        if( s2->isEmpty() ) continue;
                        sc += s2->colorMatches( c ) ? 3 : -1;
                        }
                    sc = sc * 8 + rand() % 8;
                    if( sc > best ) { best = sc; pick = i; }
                    }
                delete c;
                }
            char c = pick < 26 ? 'A' + pick : 'a' + ( pick - 26 );
            printf( "%c", c );
            placeNextPieceAt( pick );
            settle();
            moves++;
            }

        char *hist = moveHistory.getElementString();
        printf( "\",\"moves\":\"%s\",\"score\":%d,\"gameOver\":%s,\"level\":%d,\"board\":",
                hist, score, gameOver ? "true" : "false", colorPool->getLevel() );
        delete [] hist;
        dumpBoard();
        printf( "}" );
        fflush( stdout );
        }
    printf( "\n]}\n" );
    return 0;
    }
