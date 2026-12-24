#![no_std]
//! The workshop starter contract: a counter anyone can increase.
//! `increment` changes stored data, so calling it sends a real transaction that Vyber Live can see.
use soroban_sdk::{contract, contracterror, contractimpl, contracttype, Env};

#[contracttype]
enum Key {
    Count,
}

#[contracterror]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Error {
    /// `by` must be between 1 and 10.
    StepOutOfRange = 1,
}

#[contract]
pub struct Counter;

#[contractimpl]
impl Counter {
    /// Add `by` (1 to 10) to the counter and return the new total.
    pub fn increment(env: Env, by: u32) -> Result<u32, Error> {
        if by == 0 || by > 10 {
            return Err(Error::StepOutOfRange);
        }
        let total = Self::get(env.clone()) + by;
        env.storage().instance().set(&Key::Count, &total);
        env.storage().instance().extend_ttl(1000, 10000);
        Ok(total)
    }

    /// Read the total. This only reads, so the CLI answers without sending a transaction.
    pub fn get(env: Env) -> u32 {
        env.storage().instance().get(&Key::Count).unwrap_or(0)
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn counts_and_checks_the_range() {
        let env = Env::default();
        let id = env.register(Counter, ());
        let c = CounterClient::new(&env, &id);
        assert_eq!(c.get(), 0);
        assert_eq!(c.increment(&2), 2);
        assert_eq!(c.increment(&3), 5);
        assert_eq!(c.try_increment(&0), Err(Ok(Error::StepOutOfRange)));
        assert_eq!(c.try_increment(&11), Err(Ok(Error::StepOutOfRange)));
        assert_eq!(c.get(), 5);
    }
}
