// The supplied production-original.mjs is imported unchanged and covered by regression tests.
import original from './production-original.mjs';
import { wrapOriginal } from './wrapper.mjs';
export default wrapOriginal(original);
