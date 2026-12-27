import { createContext, useContext } from 'react';

/**
 * Whether the tool a component belongs to is the one on screen.
 *
 * The tabs keep every opened tool mounted, so a tool can no longer read "I am
 * mounted" as "I am being looked at". Anything that speaks for the whole window
 * — its title, a document-wide key, a file dropped anywhere, a dialog — asks
 * here first. Outside the tabs there is one tool and it is always on screen.
 */
export const ToolActiveContext = createContext(true);

export const useToolActive = () => useContext(ToolActiveContext);
