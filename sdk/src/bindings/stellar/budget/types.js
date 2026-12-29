/**
* Error Enum: Error
*/
export const Error = {
    1: { message: "BadState" },
    /**
     * The contract's owner has not chosen a session yet.
     */
    2: { message: "NoSession" },
    3: { message: "NoBudget" },
    4: { message: "BadLimit" },
    5: { message: "BadTime" },
    /**
     * The session's contract holds the money, so it cannot be paid with it.
     */
    6: { message: "BadPayee" },
    7: { message: "BadTotal" },
    /**
     * More was spent than the owner signed for, or somebody else was paid.
     */
    8: { message: "NotSigned" },
    /**
     * None, too many, or two with the same key.
     */
    9: { message: "BadPrograms" }
};
