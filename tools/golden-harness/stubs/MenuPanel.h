// Stub MenuPanel: no UI, no networking.
#ifndef MENU_PANEL_STUB_H
#define MENU_PANEL_STUB_H
#include "Panel.h"
#include "ScoreBundle.h"
#include "minorGems/system/FinishedSignalThread.h"
class MenuPanel : public Panel {
    public:
        MenuPanel( int inW, int inH ) : Panel( inW, inH ) {}
        void postScore( ScoreBundle *inScore ) { delete inScore; }
        void forceFadeOutScoreDisplay() {}
    protected:
        virtual void closePressed() {}
    };
#endif
