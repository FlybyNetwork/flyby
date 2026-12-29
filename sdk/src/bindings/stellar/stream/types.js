/**
* Error Enum: Error
*/
export const Error = {
    1: { message: "BadState" },
    /**
     * The contract's owner has not chosen a session yet.
     */
    2: { message: "NoSession" },
    3: { message: "NoStream" },
    4: { message: "BadRate" },
    5: { message: "BadTime" },
    /**
     * More was earned than the payer signed for.
     */
    6: { message: "NotSigned" }
};
