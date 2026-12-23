/**
* Error Enum: Error
*/
export const Error = {
    1: { message: "BadState" }
};
/**
 * Enum: Outcome
 */
export var Outcome;
(function (Outcome) {
    /**
     * Enum Case: Up
     */
    Outcome[Outcome["Up"] = 0] = "Up";
    /**
     * Enum Case: Down
     */
    Outcome[Outcome["Down"] = 1] = "Down";
    /**
     * Everyone got their stake back.
     */
    Outcome[Outcome["Void"] = 2] = "Void";
})(Outcome || (Outcome = {}));
