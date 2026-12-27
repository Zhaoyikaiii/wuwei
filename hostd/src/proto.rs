#![allow(clippy::result_large_err, clippy::large_enum_variant)]

pub mod wuwei {
    pub mod host {
        pub mod v2 {
            tonic::include_proto!("wuwei.host.v2");
        }
    }
}

pub use wuwei::host::v2 as pb;
